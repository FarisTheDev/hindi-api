"use strict";

const axios = require("axios");
const { headers: sharedHeaders } = require("./utils/headers");
const { cache } = require("./config/cache");

const DEFAULT_CACHE_DURATION = 3600;
const REQUEST_TIMEOUT = 15000;
const MAX_RESPONSE_SIZE = 10 * 1024 * 1024;

let cheerioPromise;

// Vercel's CommonJS function loader cannot require Cheerio's ESM-only
// parser dependencies. A dynamic import works in both local and serverless runtimes.
async function loadHtml(html) {
    if (!cheerioPromise) {
        cheerioPromise = import("cheerio").catch((error) => {
            cheerioPromise = undefined;
            throw error;
        });
    }
    const cheerio = await cheerioPromise;
    return cheerio.load(html);
}

function encode(value) {
    return encodeURIComponent(String(value));
}

function normalizeCacheConfig(cacheConfig, fallbackKey) {
    const config = cacheConfig || {};
    return {
        key: config.key || fallbackKey,
        duration: config.duration === undefined ? DEFAULT_CACHE_DURATION : config.duration
    };
}

function slugify(value) {
    return value
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .trim()
        .replace(/\s+/g, "-")
        .replace(/-+/g, "-");
}

function absoluteUrl(value, baseUrl) {
    if (!value) {
        return "";
    }

    try {
        return new URL(value, `${baseUrl}/`).href;
    } catch (error) {
        return value;
    }
}

// Cheerio 1.2/css-select 5 passes arrays of context nodes to domutils'
// removeSubsets(). Scoping each query to one element avoids that vulnerable
// multi-context path without changing the selectors used by the scraper.
function scopedSelector(selector) {
    return selector.split(",").map((part) => {
        const value = part.trim();
        return /^:scope\b/.test(value) ? value : `:scope ${value}`;
    }).join(", ");
}

function findWithin($, root, selector) {
    const scoped = scopedSelector(selector);
    const found = [];

    root.each((_, element) => {
        let context = $(element);
        if (context[0]?.type === "root") {
            context = context.children().filter((__, child) => child.name === "html").first();
        }
        if (context.length) {
            for (const match of context.find(scoped).toArray()) {
                found.push(match);
            }
        }
    });

    return $(found);
}

function findInDocument($, selector) {
    return findWithin($, $.root(), selector);
}

// domutils 3's textContent() is recursive. Use the same text semantics with an
// explicit stack so deeply nested upstream markup cannot overflow the call stack.
function textOf(value) {
    const nodes = Array.isArray(value)
        ? value
        : typeof value?.toArray === "function" ? value.toArray() : [value];
    const stack = [];
    let text = "";

    for (let index = nodes.length - 1; index >= 0; index -= 1) {
        stack.push(nodes[index]);
    }
    while (stack.length) {
        const node = stack.pop();
        if (!node || node.type === "comment") {
            continue;
        }
        if (node.type === "text") {
            text += node.data;
            continue;
        }
        if (node.children) {
            for (let index = node.children.length - 1; index >= 0; index -= 1) {
                stack.push(node.children[index]);
            }
        }
    }
    return text;
}

function responsePayload(data) {
    if (typeof data === "string") {
        return { status: true, html: data };
    }
    return data || {};
}

function failedStatus(status) {
    return status === false || status === "false" || status === 0;
}

function upstreamError(message) {
    const error = new Error(message);
    error.isUpstreamError = true;
    return error;
}

const LANGUAGE_CODES = "en|hi|jp|kn|ml|ta|te|bn";
const LANGUAGE_ORDER = LANGUAGE_CODES.split("|");
const LANGUAGE_KEYWORDS = {
    english: "en",
    hindi: "hi",
    japanese: "jp",
    kannada: "kn",
    malayalam: "ml",
    tamil: "ta",
    telugu: "te",
    bengali: "bn"
};
const LANGUAGE_SELECTOR = [
    "[data-languages]", "[data-language]", "[data-lang]", "[data-dub]", "[data-audio]",
    ".languages", ".language", ".langs", ".lang", ".fd-infor", ".fdi-item", ".info-item"
].join(", ");
const LANGUAGE_ATTRIBUTES = ["data-languages", "data-language", "data-lang", "data-dub", "data-audio"];

function sortedLanguages(languages) {
    return [...languages].sort((a, b) => LANGUAGE_ORDER.indexOf(a) - LANGUAGE_ORDER.indexOf(b));
}

function languageInfoFromText(value, { countsOnly = false } = {}) {
    const text = String(value || "").toLowerCase();
    const languages = new Set();
    let hindiEpisodes;
    let match;

    const pairPattern = new RegExp(`\\b(${LANGUAGE_CODES})\\s*:\\s*(\\d+)\\b`, "gi");
    while ((match = pairPattern.exec(text)) !== null) {
        const count = Number(match[2]);
        if (count > 0) {
            languages.add(match[1]);
        }
        if (match[1] === "hi") {
            hindiEpisodes = count;
        }
    }

    if (!countsOnly) {
        const withoutPairs = text.replace(new RegExp(`\\b(?:${LANGUAGE_CODES})\\s*:\\s*\\d+\\b`, "gi"), " ");
        const codePattern = new RegExp(`\\b(${LANGUAGE_CODES})\\b`, "gi");
        while ((match = codePattern.exec(withoutPairs)) !== null) {
            languages.add(match[1]);
        }

        for (const [keyword, code] of Object.entries(LANGUAGE_KEYWORDS)) {
            if (new RegExp(`\\b${keyword}\\b`, "i").test(text)) {
                languages.add(code);
            }
        }
    }

    return {
        languages: sortedLanguages(languages),
        ...(hindiEpisodes === undefined ? {} : { hindiEpisodes })
    };
}

function languageInfoFromNodes($, root, includeText = false) {
    const texts = [];
    const collect = (node) => {
        texts.push(textOf(node));
        for (const attribute of LANGUAGE_ATTRIBUTES) {
            const value = node.attr(attribute);
            if (value) {
                texts.push(value);
            }
        }
    };

    findWithin($, root, LANGUAGE_SELECTOR).each((_, element) => collect($(element)));
    for (const attribute of LANGUAGE_ATTRIBUTES) {
        const value = root.attr(attribute);
        if (value) {
            texts.push(value);
        }
    }
    if (includeText) {
        texts.push(textOf(root));
    }
    return languageInfoFromText(texts.join(" "));
}

function addLanguageInfo(target, info) {
    if (!info.languages.length && info.hindiEpisodes === undefined) {
        return target;
    }
    if (info.languages.length) {
        target.languages = info.languages;
    }
    target.hindi = info.languages.includes("hi");
    if (info.hindiEpisodes !== undefined) {
        target.hindiEpisodes = info.hindiEpisodes;
    }
    return target;
}

function languageRank(value) {
    // Keep the upstream order for everything except explicitly Hindi entries.
    return value.hindi === true ? 0 : 1;
}

function labelledValue($, root, label) {
    let value = "";
    findWithin($, root, ".fdi-item, .info-item, li").each((_, element) => {
        if (value) {
            return;
        }
        const text = textOf($(element)).trim();
        const match = text.match(new RegExp(`^${label}\\s*[:：]?\\s*(.+)$`, "i"));
        if (match) {
            value = match[1].trim();
        }
    });
    return value;
}

function hasNextPage($, currentPage) {
    const pagination = findInDocument($, ".pre-pagination").first();
    if (!pagination.length) {
        return false;
    }

    let next = false;
    findWithin($, pagination, "a").each((_, element) => {
        if (next) {
            return;
        }

        const link = $(element);
        const text = textOf(link).trim().toLowerCase();
        const rel = (link.attr("rel") || "").toLowerCase().split(/\s+/);
        const className = (link.attr("class") || "").toLowerCase().split(/\s+/);

        if (rel.includes("next") || className.includes("next") || text === "next" || text === "›" || text === "»") {
            next = true;
            return;
        }

        const href = link.attr("href");
        const dataPage = link.attr("data-page");
        if (!href && !dataPage) {
            return;
        }

        try {
            const linkedPage = Number(dataPage || new URL(href, "http://localhost").searchParams.get("page"));
            if (Number.isInteger(linkedPage) && linkedPage > currentPage) {
                next = true;
            }
        } catch (error) {
            // Ignore malformed pagination links and continue checking the others.
        }
    });

    return next;
}

class SatoruScraper {
    // SATORU_BASE_URL can select a mirror or a local integration-test origin.
    constructor(baseUrl = process.env.SATORU_BASE_URL || "https://satoru.one") {
        this.baseUrl = String(baseUrl).trim().replace(/\/+$/, "");
        this.headers = { ...sharedHeaders };
    }

    async request(url, options = {}) {
        return axios.get(url, {
            timeout: REQUEST_TIMEOUT,
            maxContentLength: MAX_RESPONSE_SIZE,
            maxBodyLength: MAX_RESPONSE_SIZE,
            ...options,
            headers: {
                ...this.headers,
                ...(options.headers || {})
            }
        });
    }

    cacheOptions(cacheConfig, fallbackKey) {
        const options = normalizeCacheConfig(cacheConfig, fallbackKey);
        // The cache is shared by scraper instances, so include the upstream origin.
        return {
            ...options,
            key: `${this.baseUrl}:${options.key}`
        };
    }

    async getAnimeInfo(animeId, cacheConfig) {
        const options = this.cacheOptions(cacheConfig, `info:${animeId}`);
        return cache.getOrSet(async () => {
            const response = await this.request(`${this.baseUrl}/watch/${encode(animeId)}`);
            const $ = await loadHtml(response.data);
            const info = findInDocument($, ".anime-info").first();
            const root = info.length ? info : $.root();
            const text = (selectors) => {
                for (const selector of selectors) {
                    const value = textOf(findWithin($, root, selector).first()).trim();
                    if (value) {
                        return value;
                    }
                }
                return "";
            };

            const title = text(["h1", ".title"]) || findInDocument($, "meta[property='og:title']").attr("content")?.trim() || "";
            const imageElement = findWithin($, root, "img").first();
            const image = imageElement.attr("data-src") || imageElement.attr("src") || findInDocument($, "meta[property='og:image']").attr("content") || "";
            const description = text([".description", ".desc", "#description"]) || findInDocument($, "meta[name='description']").attr("content")?.trim() || "";
            const genres = findWithin($, root, ".genres a, .genre a").map((_, element) => textOf($(element)).trim()).get().filter(Boolean);
            const scopedLanguageInfo = info.length ? languageInfoFromNodes($, root) : { languages: [] };
            const hasScopedLanguageInfo = scopedLanguageInfo.languages.length > 0 || scopedLanguageInfo.hindiEpisodes !== undefined;
            // Counted pairs are specific enough to use as a fallback only when the
            // main info container has no language data of its own. This avoids
            // attributing languages from recommended anime to the main title.
            const languageInfo = hasScopedLanguageInfo
                ? scopedLanguageInfo
                : languageInfoFromText(typeof response.data === "string" ? response.data : "", { countsOnly: true });

            return addLanguageInfo({
                id: String(animeId),
                title,
                image: absoluteUrl(image, this.baseUrl),
                description,
                genres,
                status: text([".status"]) || labelledValue($, root, "Status"),
                type: text([".type"]) || labelledValue($, root, "Type"),
                rating: text([".rating"]) || labelledValue($, root, "Rating"),
                releaseDate: text([".released", ".release-date", ".releasedate"]) || labelledValue($, root, "Released") || labelledValue($, root, "Release Date")
            }, languageInfo);
        }, options.key, options.duration);
    }

    async getEpisodeServers(episodeId, cacheConfig, requestOptions = {}) {
        const options = this.cacheOptions(cacheConfig, `servers:${episodeId}`);
        return cache.getOrSet(async () => {
            const response = await this.request(
                `${this.baseUrl}/ajax/episode/servers?episodeId=${encode(episodeId)}`,
                requestOptions
            );
            const payload = responsePayload(response.data);
            if (failedStatus(payload.status) || typeof payload.html !== "string") {
                throw upstreamError("Failed to get servers");
            }

            const $ = await loadHtml(payload.html);
            let elements = findInDocument($, ".server-item");
            if (!elements.length) {
                elements = findInDocument($, "[data-id][data-type]");
            }

            const servers = [];
            elements.each((_, element) => {
                const server = $(element);
                const id = server.attr("data-id");
                if (id === undefined || id === "") {
                    return;
                }
                servers.push(addLanguageInfo({
                    id,
                    name: textOf(findWithin($, server, "a").first()).trim() || server.attr("data-name") || textOf(server).trim(),
                    type: server.attr("data-type") || server.attr("data-server-type") || ""
                }, languageInfoFromNodes($, server, true)));
            });
            return servers.sort((a, b) => languageRank(a) - languageRank(b));
        }, options.key, options.duration);
    }

    async getStreamingUrl(serverId, referer) {
        const requestOptions = referer ? { headers: { Referer: referer } } : {};
        const response = await this.request(
            `${this.baseUrl}/ajax/episode/sources?id=${encode(serverId)}`,
            requestOptions
        );
        const data = response.data || {};
        const link = data.link || data.url;
        if (typeof link !== "string" || !link.trim()) {
            throw upstreamError("Failed to get streaming URL");
        }

        const initialUrl = absoluteUrl(link.trim(), this.baseUrl);
        if (!/^https?:\/\//i.test(initialUrl)) {
            throw upstreamError("Invalid streaming URL");
        }

        if (/\.m3u8(?:$|[?#])/i.test(initialUrl)) {
            return [{ url: initialUrl, quality: "auto", isM3U8: true }];
        }

        const pageResponse = await this.request(initialUrl, {
            ...requestOptions,
            responseType: "text"
        });
        const html = typeof pageResponse.data === "string" ? pageResponse.data : "";
        const m3u8Match = html.match(/(["'])((?:[^"']+?\.m3u8(?:[?#][^"']*)?))\1/i);
        if (m3u8Match && m3u8Match[2]) {
            const playlistPath = m3u8Match[2].replace(/\\\//g, "/").replace(/&amp;/g, "&");
            const playlistUrl = absoluteUrl(playlistPath, initialUrl);
            return [{ url: playlistUrl, quality: "auto", isM3U8: true }];
        }

        return [{ url: initialUrl, quality: "auto", isEmbed: true }];
    }

    async getVideoSources(animeId, episodeId, cacheConfig) {
        const options = this.cacheOptions(cacheConfig, `sources:${animeId}:${episodeId}`);
        return cache.getOrSet(async () => {
            const referer = this.updateReferer(animeId, episodeId);
            const servers = await this.getEpisodeServers(episodeId, {
                key: `servers:${episodeId}`,
                duration: options.duration
            }, { headers: { Referer: referer } });

            if (!servers.length) {
                throw upstreamError("No servers found");
            }

            const rankedServers = [...servers].sort((a, b) => languageRank(a) - languageRank(b));
            const failures = [];
            const sources = await Promise.all(rankedServers.map(async (server) => {
                try {
                    const serverSources = await this.getStreamingUrl(server.id, referer);
                    return serverSources.map((source) => ({
                        ...source,
                        serverId: server.id,
                        ...(server.languages || server.hindi !== undefined ? {
                            ...(server.languages ? { languages: server.languages } : {}),
                            hindi: server.hindi,
                            ...(server.hindiEpisodes !== undefined ? { hindiEpisodes: server.hindiEpisodes } : {})
                        } : {})
                    }));
                } catch (error) {
                    failures.push(error);
                    console.warn(`Failed to get source from server ${server.id}:`, error.message);
                    return null;
                }
            }));
            const flattened = sources.filter((source) => source !== null).flat();
            if (!flattened.length && failures.length) {
                throw failures[0];
            }
            return flattened;
        }, options.key, options.duration);
    }

    async getEpisodes(animeId, cacheConfig) {
        const options = this.cacheOptions(cacheConfig, `episodes:${animeId}`);
        return cache.getOrSet(async () => {
            const response = await this.request(`${this.baseUrl}/ajax/episode/list/${encode(animeId)}`);
            const payload = responsePayload(response.data);
            if (failedStatus(payload.status) || typeof payload.html !== "string") {
                throw upstreamError("Failed to get episodes list");
            }

            const $ = await loadHtml(payload.html);
            let elements = findInDocument($, ".ep-item");
            if (!elements.length) {
                elements = findInDocument($, "[data-id][data-number]");
            }

            const episodes = [];
            elements.each((index, element) => {
                const episode = $(element);
                const name = findWithin($, episode, ".ep-name").first();
                const parsedNumber = Number.parseInt(episode.attr("data-number") || "", 10);
                episodes.push(addLanguageInfo({
                    id: episode.attr("data-id") || "",
                    number: Number.isFinite(parsedNumber) ? parsedNumber : index + 1,
                    title: name.attr("title")?.trim() || textOf(name).trim() || episode.attr("title")?.trim() || "",
                    japaneseTitle: name.attr("data-jname")?.trim() || textOf(findWithin($, episode, ".jp-name").first()).trim()
                }, languageInfoFromNodes($, episode)));
            });

            return {
                episodes,
                totalEpisodes: episodes.length
            };
        }, options.key, options.duration);
    }

    async search(query, page = 1, cacheConfig) {
        if (typeof query !== "string" || !query.trim()) {
            throw new Error("Query parameter is required");
        }
        const currentPage = Number(page);
        if (!Number.isInteger(currentPage) || currentPage < 1) {
            throw new Error("Page must be a positive integer");
        }

        const options = this.cacheOptions(cacheConfig, `search:${query}:${currentPage}`);
        return cache.getOrSet(async () => {
            const url = `${this.baseUrl}/filter?keyword=${encode(query)}&page=${currentPage}`;
            const response = await this.request(url);
            const $ = await loadHtml(response.data);
            const results = [];

            findInDocument($, ".flw-item").each((_, element) => {
                const item = $(element);
                const poster = findWithin($, item, ".film-poster-ahref").first();
                const posterImage = findWithin($, item, ".film-poster-img").first();
                const posterImageElement = findWithin($, poster, "img").first();
                const itemImage = findWithin($, item, "img").first();
                const image = posterImage.attr("data-src") || posterImage.attr("src") || posterImageElement.attr("data-src") || posterImageElement.attr("src") || itemImage.attr("data-src") || itemImage.attr("src") || "";
                const idValue = poster.attr("data-id") || findWithin($, item, "[data-id]").first().attr("data-id");
                const id = Number.parseInt(idValue || "", 10);
                const title = textOf(findWithin($, item, ".film-name .dynamic-name").first()).trim() || textOf(findWithin($, item, ".film-name").first()).trim() || poster.attr("title")?.trim() || "";
                const type = textOf(findWithin($, item, ".fd-infor .fdi-item").first()).trim();

                if (title && Number.isFinite(id)) {
                    results.push(addLanguageInfo({
                        id,
                        title: slugify(title),
                        image: absoluteUrl(image, this.baseUrl),
                        type
                    }, languageInfoFromNodes($, item)));
                }
            });
            results.sort((a, b) => languageRank(a) - languageRank(b));

            const totalText = textOf(findInDocument($, ".total-results").first()).trim() || findInDocument($, "[data-total-results]").first().attr("data-total-results") || "";
            const parsedTotal = Number.parseInt(totalText.replace(/[^0-9-]/g, ""), 10);

            return {
                success: true,
                data: {
                    results,
                    currentPage,
                    hasNextPage: hasNextPage($, currentPage),
                    totalResults: Number.isFinite(parsedTotal) ? parsedTotal : undefined
                }
            };
        }, options.key, options.duration);
    }

    updateReferer(animeId, episodeId) {
        return `${this.baseUrl}/watch/${encode(animeId)}?ep=${encode(episodeId)}`;
    }

    async getSatoruAnimeId(title, cacheConfig) {
        const options = this.cacheOptions(cacheConfig, `id:${title}`);
        return cache.getOrSet(async () => {
            const response = await this.request(`${this.baseUrl}/watch/${encode(title)}`);
            const html = typeof response.data === "string" ? response.data : "";
            const movieIdMatch = html.match(/\bmovieId\s*=\s*["']?(\d+)["']?\s*;?/);
            if (!movieIdMatch) {
                throw upstreamError("Could not find anime ID");
            }
            return Number.parseInt(movieIdMatch[1], 10);
        }, options.key, options.duration);
    }
}

const defaultScraper = new SatoruScraper();

function getSatoruAnimeId(title, cacheConfig) {
    const scraper = this instanceof SatoruScraper ? this : defaultScraper;
    return scraper.getSatoruAnimeId(title, cacheConfig);
}

module.exports = {
    SatoruScraper,
    getSatoruAnimeId
};

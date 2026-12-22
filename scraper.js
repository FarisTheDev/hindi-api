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

function responsePayload(data) {
    if (typeof data === "string") {
        return { status: true, html: data };
    }
    return data || {};
}

function failedStatus(status) {
    return status === false || status === "false" || status === 0;
}

function labelledValue($, root, label) {
    let value = "";
    root.find(".fdi-item, .info-item, li").each((_, element) => {
        if (value) {
            return;
        }
        const text = $(element).text().trim();
        const match = text.match(new RegExp(`^${label}\\s*[:：]?\\s*(.+)$`, "i"));
        if (match) {
            value = match[1].trim();
        }
    });
    return value;
}

function hasNextPage($, currentPage) {
    const pagination = $(".pre-pagination").first();
    if (!pagination.length) {
        return false;
    }

    let next = false;
    pagination.find("a").each((_, element) => {
        if (next) {
            return;
        }

        const link = $(element);
        const text = link.text().trim().toLowerCase();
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
    constructor(baseUrl = "https://satoru.one") {
        this.baseUrl = String(baseUrl).replace(/\/+$/, "");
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
            const info = $(".anime-info").first();
            const root = info.length ? info : $.root();
            const text = (selectors) => {
                for (const selector of selectors) {
                    const value = root.find(selector).first().text().trim();
                    if (value) {
                        return value;
                    }
                }
                return "";
            };

            const title = text(["h1", ".title"]) || $("meta[property='og:title']").attr("content")?.trim() || "";
            const imageElement = root.find("img").first();
            const image = imageElement.attr("data-src") || imageElement.attr("src") || $("meta[property='og:image']").attr("content") || "";
            const description = text([".description", ".desc", "#description"]) || $("meta[name='description']").attr("content")?.trim() || "";
            const genres = root.find(".genres a, .genre a").map((_, element) => $(element).text().trim()).get().filter(Boolean);

            return {
                id: String(animeId),
                title,
                image: absoluteUrl(image, this.baseUrl),
                description,
                genres,
                status: text([".status"]) || labelledValue($, root, "Status"),
                type: text([".type"]) || labelledValue($, root, "Type"),
                rating: text([".rating"]) || labelledValue($, root, "Rating"),
                releaseDate: text([".released", ".release-date", ".releasedate"]) || labelledValue($, root, "Released") || labelledValue($, root, "Release Date")
            };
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
                throw new Error("Failed to get servers");
            }

            const $ = await loadHtml(payload.html);
            let elements = $(".server-item");
            if (!elements.length) {
                elements = $("[data-id][data-type]");
            }

            const servers = [];
            elements.each((_, element) => {
                const server = $(element);
                const id = server.attr("data-id");
                if (id === undefined || id === "") {
                    return;
                }
                servers.push({
                    id,
                    name: server.find("a").first().text().trim() || server.attr("data-name") || server.text().trim(),
                    type: server.attr("data-type") || server.attr("data-server-type") || ""
                });
            });
            return servers;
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
            throw new Error("Failed to get streaming URL");
        }

        const initialUrl = absoluteUrl(link.trim(), this.baseUrl);
        if (!/^https?:\/\//i.test(initialUrl)) {
            throw new Error("Invalid streaming URL");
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
                throw new Error("No servers found");
            }

            const sources = await Promise.all(servers.map(async (server) => {
                try {
                    return await this.getStreamingUrl(server.id, referer);
                } catch (error) {
                    console.warn(`Failed to get source from server ${server.id}:`, error.message);
                    return null;
                }
            }));
            return sources.filter((source) => source !== null).flat();
        }, options.key, options.duration);
    }

    async getEpisodes(animeId, cacheConfig) {
        const options = this.cacheOptions(cacheConfig, `episodes:${animeId}`);
        return cache.getOrSet(async () => {
            const response = await this.request(`${this.baseUrl}/ajax/episode/list/${encode(animeId)}`);
            const payload = responsePayload(response.data);
            if (failedStatus(payload.status) || typeof payload.html !== "string") {
                throw new Error("Failed to get episodes list");
            }

            const $ = await loadHtml(payload.html);
            let elements = $(".ep-item");
            if (!elements.length) {
                elements = $("[data-id][data-number]");
            }

            const episodes = [];
            elements.each((index, element) => {
                const episode = $(element);
                const name = episode.find(".ep-name").first();
                const parsedNumber = Number.parseInt(episode.attr("data-number") || "", 10);
                episodes.push({
                    id: episode.attr("data-id") || "",
                    number: Number.isFinite(parsedNumber) ? parsedNumber : index + 1,
                    title: name.attr("title")?.trim() || name.text().trim() || episode.attr("title")?.trim() || "",
                    japaneseTitle: name.attr("data-jname")?.trim() || episode.find(".jp-name").first().text().trim()
                });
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

            $(".flw-item").each((_, element) => {
                const item = $(element);
                const poster = item.find(".film-poster-ahref").first();
                const posterImage = item.find(".film-poster-img").first();
                const image = posterImage.attr("data-src") || posterImage.attr("src") || poster.find("img").first().attr("data-src") || poster.find("img").first().attr("src") || item.find("img").first().attr("data-src") || item.find("img").first().attr("src") || "";
                const idValue = poster.attr("data-id") || item.find("[data-id]").first().attr("data-id");
                const id = Number.parseInt(idValue || "", 10);
                const title = item.find(".film-name .dynamic-name").first().text().trim() || item.find(".film-name").first().text().trim() || poster.attr("title")?.trim() || "";
                const type = item.find(".fd-infor .fdi-item").first().text().trim();

                if (title && Number.isFinite(id)) {
                    results.push({
                        id,
                        title: slugify(title),
                        image: absoluteUrl(image, this.baseUrl),
                        type
                    });
                }
            });

            const totalText = $(".total-results").first().text().trim() || $("[data-total-results]").first().attr("data-total-results") || "";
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
                throw new Error("Could not find anime ID");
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

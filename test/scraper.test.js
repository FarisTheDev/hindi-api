"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, beforeEach, test } = require("node:test");
const { SatoruScraper } = require("../scraper");
const { cache } = require("../config/cache");

let server;
let baseUrl;
let requests;

function sendHtml(res, html) {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(html);
}

function sendJson(res, value) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
}

before(async () => {
    requests = [];
    server = http.createServer((req, res) => {
        const url = new URL(req.url, "http://localhost");
        requests.push({ path: url.pathname, query: url.searchParams });

        if (url.pathname === "/filter" && url.searchParams.get("keyword") === "zero-hindi") {
            return sendHtml(res, `
                <div class="flw-item">
                    <a class="film-poster-ahref" data-id="790" href="/watch/zero-hindi"><img src="/zero.jpg"></a>
                    <div class="film-name"><a class="dynamic-name">Zero Hindi</a></div>
                    <div class="fd-infor"><span class="languages">en:35 | hi:0</span></div>
                </div>
            `);
        }

        if (url.pathname === "/filter" && url.searchParams.get("keyword") === "indexed-languages") {
            return sendHtml(res, `
                <div class="flw-item">
                    <a class="film-poster-ahref" data-id="789" href="/watch/indexed-anime"><img src="/indexed.jpg"></a>
                    <div class="film-name"><a class="dynamic-name">Indexed Anime</a></div>
                    <div class="fd-infor"><span class="fdi-item">TV</span><span>multi , en , hi , jp , ta , te</span></div>
                </div>
            `);
        }

        if (url.pathname === "/filter" && url.searchParams.get("keyword") === "languages") {
            return sendHtml(res, `
                <div class="flw-item">
                    <a class="film-poster-ahref" data-id="456" href="/watch/another-anime">
                        <img class="film-poster-img" src="https://cdn.example.com/another.jpg">
                    </a>
                    <div class="film-name"><a class="dynamic-name">Another Anime</a></div>
                    <div class="fd-infor"><span class="fdi-item">Movie</span><span class="languages">en, hi:48, jp</span></div>
                </div>
                <div class="flw-item">
                    <a class="film-poster-ahref" data-id="123" href="/watch/example-anime">
                        <img class="film-poster-img" src="/images/example.jpg">
                    </a>
                    <div class="film-name"><a class="dynamic-name">Example Anime!</a></div>
                    <div class="fd-infor"><span class="fdi-item">TV</span><span class="languages">en, jp</span></div>
                </div>
            `);
        }

        if (url.pathname === "/filter") {
            return sendHtml(res, `
                <div class="flw-item">
                    <a class="film-poster-ahref" data-id="123" href="/watch/example-anime">
                        <img class="film-poster-img" src="/placeholder.jpg" data-src="/images/example.jpg">
                    </a>
                    <div class="film-name"><a class="dynamic-name">Example Anime!</a></div>
                    <div class="fd-infor"><span class="fdi-item">TV</span></div>
                </div>
                <div class="flw-item">
                    <a class="film-poster-ahref" data-id="456" href="/watch/another-anime">
                        <img class="film-poster-img" src="https://cdn.example.com/another.jpg">
                    </a>
                    <div class="film-name"><a class="dynamic-name">Another Anime</a></div>
                    <div class="fd-infor"><span class="fdi-item">Movie</span></div>
                </div>
                <div class="total-results">50 results</div>
                <div class="pre-pagination"><a class="page-link" href="/filter?page=3">3</a></div>
            `);
        }

        if (url.pathname === "/watch/deep-anime") {
            const depth = 5000;
            return sendHtml(res, `
                <div class="anime-info">
                    <h1>Deep Anime</h1>
                    <div class="description">${"<div>".repeat(depth)}deep text${"</div>".repeat(depth)}</div>
                    <div class="languages">en, hi</div>
                </div>
            `);
        }

        if (url.pathname === "/watch/indexed-anime") {
            return sendHtml(res, `
                <div class="anime-info">
                    <h1>Indexed Anime</h1>
                    <div class="metadata">multi:24 | en:18 | hi:18 | jp:18 | ta:18 | te:18</div>
                </div>
                <div class="recommended"><span class="languages">en , jp</span></div>
            `);
        }

        if (url.pathname === "/watch/example-anime") {
            return sendHtml(res, `
                <div class="anime-info">
                    <h1>Example Anime</h1>
                    <img src="/placeholder.jpg" data-src="/images/info.jpg">
                    <div class="description">A description</div>
                    <div class="genres"><a>Action</a><a>Adventure</a></div>
                    <div class="languages">en:35 | hi:48 | jp:35</div>
                    <span class="status">Ongoing</span>
                    <span class="type">TV</span>
                    <span class="rating">PG-13</span>
                    <span class="released">2023</span>
                </div>
                <script>const movieId = 123;</script>
            `);
        }

        if (url.pathname === "/watch/id-title") {
            return sendHtml(res, "<script>const movieId = '456';</script>");
        }

        if (url.pathname === "/ajax/episode/list/language") {
            return sendJson(res, {
                status: true,
                html: '<div class="ep-item" data-id="ep-hi" data-number="1"><span class="ep-name" title="Hindi Episode"></span><span class="languages">hi:2</span></div>'
            });
        }

        if (url.pathname === "/ajax/episode/list/123") {
            return sendJson(res, {
                status: true,
                html: `
                    <div class="ep-item" data-id="ep-1" data-number="1">
                        <span class="ep-name" title="Episode 1" data-jname="エピソード 1"></span>
                    </div>
                    <div class="ep-item" data-id="ep-2" data-number="2">
                        <span class="ep-name" title="Episode 2" data-jname="エピソード 2"></span>
                    </div>
                `
            });
        }

        if (url.pathname === "/ajax/episode/servers") {
            if (url.searchParams.get("episodeId") === "rank") {
                return sendJson(res, {
                    status: true,
                    html: `
                        <div class="server-item" data-id="server-en" data-type="direct" data-language="en"><a>English Server</a></div>
                        <div class="server-item" data-id="server-hi" data-type="direct" data-language="hi"><a>Hindi Server</a></div>
                    `
                });
            }
            return sendJson(res, {
                status: true,
                html: '<div class="server-item" data-id="server-1" data-type="direct" data-language="hi"><a>Server 1</a></div>'
            });
        }

        if (url.pathname === "/ajax/episode/sources") {
            return sendJson(res, { link: `/embed/${url.searchParams.get("id")}` });
        }

        if (url.pathname === "/embed/server-1") {
            return sendHtml(res, '<script>const source = "/media/master.m3u8?token=abc";</script>');
        }

        if (url.pathname === "/embed/server-en" || url.pathname === "/embed/server-hi") {
            const serverName = url.pathname.split("/").pop();
            return sendHtml(res, `<script>const source = "/media/${serverName}.m3u8?token=abc";</script>`);
        }

        res.writeHead(404);
        res.end("Not found");
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
    cache.clear();
    requests.length = 0;
});

test("search uses the requested page and returns documented result fields", async () => {
    const scraper = new SatoruScraper(baseUrl);
    const result = await scraper.search("Example Anime", 2);

    assert.equal(result.success, true);
    assert.equal(result.data.currentPage, 2);
    assert.equal(result.data.hasNextPage, true);
    assert.equal(result.data.totalResults, 50);
    assert.deepEqual(result.data.results[0], {
        id: 123,
        title: "example-anime",
        image: `${baseUrl}/images/example.jpg`,
        type: "TV"
    });
    const searchRequest = requests.find((request) => request.path === "/filter");
    assert.equal(searchRequest.query.get("keyword"), "Example Anime");
    assert.equal(searchRequest.query.get("page"), "2");
});

test("anime information and ID lookup use the watch page", async () => {
    const scraper = new SatoruScraper(baseUrl);
    const info = await scraper.getAnimeInfo("example-anime");

    assert.equal(info.title, "Example Anime");
    assert.equal(info.image, `${baseUrl}/images/info.jpg`);
    assert.deepEqual(info.genres, ["Action", "Adventure"]);
    assert.equal(info.releaseDate, "2023");
    assert.deepEqual(info.languages, ["en", "hi", "jp"]);
    assert.equal(info.hindi, true);
    assert.equal(info.hindiEpisodes, 48);

    const firstId = await scraper.getSatoruAnimeId("id-title");
    const secondId = await scraper.getSatoruAnimeId("id-title");
    assert.equal(firstId, 456);
    assert.equal(secondId, 456);
    assert.equal(requests.filter((request) => request.path === "/watch/id-title").length, 1);
});

test("deep upstream markup does not overflow recursive text extraction", async () => {
    const scraper = new SatoruScraper(baseUrl);
    const info = await scraper.getAnimeInfo("deep-anime");

    assert.equal(info.title, "Deep Anime");
    assert.equal(info.description, "deep text");
    assert.equal(info.hindi, true);
});

test("episodes and servers are parsed from upstream HTML", async () => {
    const scraper = new SatoruScraper(baseUrl);
    const episodeList = await scraper.getEpisodes("123");
    const servers = await scraper.getEpisodeServers("ep-1");

    assert.equal(episodeList.totalEpisodes, 2);
    assert.deepEqual(episodeList.episodes[0], {
        id: "ep-1",
        number: 1,
        title: "Episode 1",
        japaneseTitle: "エピソード 1"
    });
    assert.deepEqual(servers, [{
        id: "server-1",
        name: "Server 1",
        type: "direct",
        languages: ["hi"],
        hindi: true
    }]);

    const languageEpisodes = await scraper.getEpisodes("language");
    assert.deepEqual(languageEpisodes.episodes[0].languages, ["hi"]);
    assert.equal(languageEpisodes.episodes[0].hindi, true);
    assert.equal(languageEpisodes.episodes[0].hindiEpisodes, 2);
});

test("video sources resolve relative playlist URLs", async () => {
    const scraper = new SatoruScraper(baseUrl);
    const sources = await scraper.getVideoSources("123", "ep-1");

    assert.deepEqual(sources, [{
        url: `${baseUrl}/media/master.m3u8?token=abc`,
        quality: "auto",
        isM3U8: true,
        serverId: "server-1",
        languages: ["hi"],
        hindi: true
    }]);
    const sourceRequest = requests.find((request) => request.path === "/ajax/episode/sources");
    assert.equal(sourceRequest.query.get("id"), "server-1");
});

test("language metadata is exposed and Hindi results are ranked first", async () => {
    const scraper = new SatoruScraper(baseUrl);
    const result = await scraper.search("languages");

    assert.deepEqual(result.data.results.map((item) => item.id), [456, 123]);
    assert.deepEqual(result.data.results[0].languages, ["en", "hi", "jp"]);
    assert.equal(result.data.results[0].hindi, true);
    assert.equal(result.data.results[0].hindiEpisodes, 48);
    assert.deepEqual(result.data.results[1].languages, ["en", "jp"]);
    assert.equal(result.data.results[1].hindi, false);
});

test("indexed language lists and counted multi-language metadata are parsed", async () => {
    const scraper = new SatoruScraper(baseUrl);
    const result = await scraper.search("indexed-languages");

    assert.deepEqual(result.data.results[0].languages, ["en", "hi", "jp", "ta", "te"]);
    assert.equal(result.data.results[0].hindi, true);

    const info = await scraper.getAnimeInfo("indexed-anime");
    assert.deepEqual(info.languages, ["en", "hi", "jp", "ta", "te"]);
    assert.equal(info.hindi, true);
    assert.equal(info.hindiEpisodes, 18);
});

test("zero Hindi counts do not mark an item as Hindi", async () => {
    const scraper = new SatoruScraper(baseUrl);
    const result = await scraper.search("zero-hindi");

    assert.deepEqual(result.data.results[0].languages, ["en"]);
    assert.equal(result.data.results[0].hindi, false);
    assert.equal(result.data.results[0].hindiEpisodes, 0);
});

test("video sources prioritize Hindi servers and retain server metadata", async () => {
    const scraper = new SatoruScraper(baseUrl);
    const servers = await scraper.getEpisodeServers("rank");
    assert.deepEqual(servers.map((server) => server.id), ["server-hi", "server-en"]);

    const sources = await scraper.getVideoSources("123", "rank");

    assert.deepEqual(sources.map((source) => source.serverId), ["server-hi", "server-en"]);
    assert.equal(sources[0].hindi, true);
    assert.deepEqual(sources[0].languages, ["hi"]);
    assert.equal(sources[1].hindi, false);
    assert.deepEqual(sources[1].languages, ["en"]);
});

test("video source failures are not returned as successful empty results", async () => {
    const scraper = new SatoruScraper(baseUrl);
    scraper.getEpisodeServers = async () => [{ id: "broken-server" }];
    scraper.getStreamingUrl = async () => {
        const error = new Error("Request failed with status code 403");
        error.isAxiosError = true;
        error.response = { status: 403 };
        throw error;
    };

    await assert.rejects(
        () => scraper.getVideoSources("123", "broken"),
        (error) => error.isAxiosError === true && error.response.status === 403
    );
});

test("the upstream origin can be configured with SATORU_BASE_URL", async () => {
    const previousOrigin = process.env.SATORU_BASE_URL;
    process.env.SATORU_BASE_URL = baseUrl;
    try {
        const scraper = new SatoruScraper();
        assert.equal(await scraper.getSatoruAnimeId("id-title"), 456);
    } finally {
        if (previousOrigin === undefined) {
            delete process.env.SATORU_BASE_URL;
        } else {
            process.env.SATORU_BASE_URL = previousOrigin;
        }
    }
});

test("invalid search pages are rejected", async () => {
    const scraper = new SatoruScraper(baseUrl);
    await assert.rejects(() => scraper.search("example", 0), /positive integer/);
});

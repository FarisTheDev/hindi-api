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

        if (url.pathname === "/watch/example-anime") {
            return sendHtml(res, `
                <div class="anime-info">
                    <h1>Example Anime</h1>
                    <img src="/placeholder.jpg" data-src="/images/info.jpg">
                    <div class="description">A description</div>
                    <div class="genres"><a>Action</a><a>Adventure</a></div>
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
            return sendJson(res, {
                status: true,
                html: '<div class="server-item" data-id="server-1" data-type="direct"><a>Server 1</a></div>'
            });
        }

        if (url.pathname === "/ajax/episode/sources") {
            return sendJson(res, { link: "/embed/server-1" });
        }

        if (url.pathname === "/embed/server-1") {
            return sendHtml(res, '<script>const source = "/media/master.m3u8?token=abc";</script>');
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

    const firstId = await scraper.getSatoruAnimeId("id-title");
    const secondId = await scraper.getSatoruAnimeId("id-title");
    assert.equal(firstId, 456);
    assert.equal(secondId, 456);
    assert.equal(requests.filter((request) => request.path === "/watch/id-title").length, 1);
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
    assert.deepEqual(servers, [{ id: "server-1", name: "Server 1", type: "direct" }]);
});

test("video sources resolve relative playlist URLs", async () => {
    const scraper = new SatoruScraper(baseUrl);
    const sources = await scraper.getVideoSources("123", "ep-1");

    assert.deepEqual(sources, [{
        url: `${baseUrl}/media/master.m3u8?token=abc`,
        quality: "auto",
        isM3U8: true
    }]);
    const sourceRequest = requests.find((request) => request.path === "/ajax/episode/sources");
    assert.equal(sourceRequest.query.get("id"), "server-1");
});

test("invalid search pages are rejected", async () => {
    const scraper = new SatoruScraper(baseUrl);
    await assert.rejects(() => scraper.search("example", 0), /positive integer/);
});

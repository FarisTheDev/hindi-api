"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { test } = require("node:test");
const express = require("express");
const app = require("../server");
const { createHealthCheck } = app;
const { createApiRouter } = require("../api");

async function withServer(application, run) {
    const server = application.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
        await run(baseUrl);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

test("the exported app serves health and documentation without starting on import", async () => {
    await withServer(app, async (baseUrl) => {
        const health = await fetch(`${baseUrl}/`);
        assert.equal(health.status, 200);
        assert.deepEqual(await health.json(), {
            status: "ok",
            message: "Satoru Anime API is running"
        });

        const docs = await fetch(`${baseUrl}/docs/`);
        assert.equal(docs.status, 200);
        assert.match(await docs.text(), /Swagger UI/);

        const missing = await fetch(`${baseUrl}/not-a-route`);
        assert.equal(missing.status, 404);
        assert.deepEqual(await missing.json(), { success: false, error: "Not Found" });
    });
});

test("API health reports upstream availability and blocking", async () => {
    let requestedUrl;
    const healthyApp = express();
    healthyApp.get("/api/health", createHealthCheck({
        baseUrl: "http://upstream.invalid",
        async request(url) {
            requestedUrl = url;
            return { status: 200 };
        }
    }));

    await withServer(healthyApp, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/health`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            status: "ok",
            message: "Satoru Anime API is running",
            upstream: "ok",
            upstreamStatus: 200
        });
        assert.equal(requestedUrl, "http://upstream.invalid/anime/tv");
    });

    const blockedError = new Error("Request failed with status code 403");
    blockedError.isAxiosError = true;
    blockedError.response = { status: 403 };
    const blockedApp = express();
    blockedApp.get("/api/health", createHealthCheck({
        baseUrl: "http://upstream.invalid",
        async request() {
            throw blockedError;
        }
    }));

    await withServer(blockedApp, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/health`);
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), {
            status: "degraded",
            message: "Satoru Anime API upstream is unavailable",
            upstream: "blocked",
            upstreamStatus: 403
        });
    });
});

test("API routes preserve the documented response envelopes and validate search input", async () => {
    const calls = [];
    const scraper = {
        async search(query, page) {
            calls.push({ query, page });
            return { success: true, data: { results: [], currentPage: page } };
        },
        async getAnimeInfo(id) {
            return { id };
        },
        async getEpisodes(id) {
            return { episodes: [], totalEpisodes: 0, id };
        },
        async getEpisodeServers(id) {
            return [{ id, name: "Server", type: "direct" }];
        },
        async getVideoSources(animeId, episodeId) {
            return [{ url: `https://example.com/${animeId}/${episodeId}.m3u8`, quality: "auto", isM3U8: true }];
        },
        async getSatoruAnimeId() {
            return 123;
        }
    };
    const api = express();
    api.use("/api", createApiRouter(scraper));

    await withServer(api, async (baseUrl) => {
        const search = await fetch(`${baseUrl}/api/search?query=example&page=2`);
        assert.equal(search.status, 200);
        assert.deepEqual(await search.json(), { success: true, data: { results: [], currentPage: 2 } });
        assert.deepEqual(calls[0], { query: "example", page: 2 });

        const missingQuery = await fetch(`${baseUrl}/api/search`);
        assert.equal(missingQuery.status, 400);
        assert.equal((await missingQuery.json()).success, false);

        const invalidPage = await fetch(`${baseUrl}/api/search?query=example&page=nope`);
        assert.equal(invalidPage.status, 400);

        const info = await fetch(`${baseUrl}/api/info/123`);
        assert.deepEqual(await info.json(), { success: true, data: { id: "123" } });

        const episodes = await fetch(`${baseUrl}/api/episodes/123`);
        assert.equal((await episodes.json()).success, true);

        const servers = await fetch(`${baseUrl}/api/servers/ep-1`);
        assert.equal((await servers.json()).data[0].id, "ep-1");

        const sources = await fetch(`${baseUrl}/api/sources/123/ep-1`);
        assert.equal((await sources.json()).data[0].isM3U8, true);

        const id = await fetch(`${baseUrl}/api/id/example-anime`);
        assert.deepEqual(await id.json(), { success: true, data: { id: 123 } });
    });
});

test("upstream parser and timeout failures use gateway errors", async () => {
    const timeoutError = new Error("timeout of 15000ms exceeded");
    timeoutError.isAxiosError = true;
    timeoutError.code = "ETIMEDOUT";
    const parserError = new Error("Failed to get episodes list");
    parserError.isUpstreamError = true;
    const api = express();
    api.use("/api", createApiRouter({
        async search(query) {
            throw query === "timeout" ? timeoutError : parserError;
        }
    }));

    await withServer(api, async (baseUrl) => {
        const timeout = await fetch(`${baseUrl}/api/search?query=timeout`);
        assert.equal(timeout.status, 504);
        assert.deepEqual(await timeout.json(), {
            success: false,
            error: "Upstream request timed out"
        });

        const parser = await fetch(`${baseUrl}/api/search?query=parser`);
        assert.equal(parser.status, 502);
        assert.deepEqual(await parser.json(), {
            success: false,
            error: "Failed to get episodes list"
        });
    });
});

test("upstream failures return a structured gateway error", async () => {
    const upstreamError = new Error("Request failed with status code 403");
    upstreamError.isAxiosError = true;
    upstreamError.response = { status: 403 };
    upstreamError.config = { url: "https://upstream.invalid/filter" };
    const api = express();
    api.use("/api", createApiRouter({
        async search() {
            throw upstreamError;
        }
    }));

    await withServer(api, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/search?query=naruto`);
        assert.equal(response.status, 502);
        assert.deepEqual(await response.json(), {
            success: false,
            error: "Upstream request failed with status 403",
            upstreamStatus: 403
        });
    });
});

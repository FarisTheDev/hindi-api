"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { test } = require("node:test");
const express = require("express");
const app = require("../server");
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

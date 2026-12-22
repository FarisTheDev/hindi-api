const express = require("express");
const { SatoruScraper } = require("./scraper");

const DEFAULT_CACHE_CONFIG = {
    duration: 3600 // 1 hour in seconds
};

function createApiRouter(scraper = new SatoruScraper()) {
    const router = express.Router();

    const errorHandler = (err, req, res, next) => {
        console.error(err);
        if (res.headersSent) {
            return next(err);
        }
        res.status(err.status || err.statusCode || 500).json({
            success: false,
            error: err.message || "Internal Server Error"
        });
    };

    // Search anime
    router.get("/search", async (req, res, next) => {
        try {
            const query = typeof req.query.query === "string" ? req.query.query.trim() : "";
            const page = req.query.page === undefined ? 1 : Number(req.query.page);
            if (!query) {
                return res.status(400).json({
                    success: false,
                    error: "Query parameter is required"
                });
            }
            if (!Number.isInteger(page) || page < 1) {
                return res.status(400).json({
                    success: false,
                    error: "Page must be a positive integer"
                });
            }

            const results = await scraper.search(query, page, {
                key: `search:${query}:${page}`,
                ...DEFAULT_CACHE_CONFIG
            });
            res.json(results);
        } catch (error) {
            next(error);
        }
    });

    // Get anime info
    router.get("/info/:animeId", async (req, res, next) => {
        try {
            const { animeId } = req.params;
            const info = await scraper.getAnimeInfo(animeId, {
                key: `info:${animeId}`,
                ...DEFAULT_CACHE_CONFIG
            });
            res.json({
                success: true,
                data: info
            });
        } catch (error) {
            next(error);
        }
    });

    // Get episodes list
    router.get("/episodes/:animeId", async (req, res, next) => {
        try {
            const { animeId } = req.params;
            const episodes = await scraper.getEpisodes(animeId, {
                key: `episodes:${animeId}`,
                ...DEFAULT_CACHE_CONFIG
            });
            res.json({
                success: true,
                data: episodes
            });
        } catch (error) {
            next(error);
        }
    });

    // Get episode servers
    router.get("/servers/:episodeId", async (req, res, next) => {
        try {
            const { episodeId } = req.params;
            const servers = await scraper.getEpisodeServers(episodeId, {
                key: `servers:${episodeId}`,
                ...DEFAULT_CACHE_CONFIG
            });
            res.json({
                success: true,
                data: servers
            });
        } catch (error) {
            next(error);
        }
    });

    // Get video sources
    router.get("/sources/:animeId/:episodeId", async (req, res, next) => {
        try {
            const { animeId, episodeId } = req.params;
            const sources = await scraper.getVideoSources(animeId, episodeId, {
                key: `sources:${animeId}:${episodeId}`,
                ...DEFAULT_CACHE_CONFIG
            });
            res.json({
                success: true,
                data: sources
            });
        } catch (error) {
            next(error);
        }
    });

    // Get Satoru Anime ID by title
    router.get("/id/:title", async (req, res, next) => {
        try {
            const { title } = req.params;
            const id = await scraper.getSatoruAnimeId(title, {
                key: `id:${title}`,
                ...DEFAULT_CACHE_CONFIG
            });
            res.json({
                success: true,
                data: { id }
            });
        } catch (error) {
            next(error);
        }
    });

    router.use(errorHandler);
    return router;
}

const router = createApiRouter();

module.exports = router;
module.exports.createApiRouter = createApiRouter;

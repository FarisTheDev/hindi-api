const express = require("express");
const cors = require("cors");
const swaggerUi = require("swagger-ui-express");
const apiDocs = require("./api-docs.json");
const apiRoutes = require("./api");
const { SatoruScraper } = require("./scraper");

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.disable("x-powered-by");
app.use(cors());
app.use(express.json());

// Health check endpoints
const healthCheck = (req, res) => {
    res.json({
        status: "ok",
        message: "Satoru Anime API is running"
    });
};
app.get("/", healthCheck);

function createHealthCheck(scraper = new SatoruScraper()) {
    return async (req, res) => {
        try {
            const response = await scraper.request(`${scraper.baseUrl}/anime/tv`, {
                timeout: 5000,
                responseType: "text"
            });
            res.json({
                status: "ok",
                message: "Satoru Anime API is running",
                upstream: "ok",
                upstreamStatus: response.status
            });
        } catch (error) {
            const upstreamStatus = Number.isInteger(error.response?.status) ? error.response.status : undefined;
            const timedOut = error.code === "ECONNABORTED" || error.code === "ETIMEDOUT";
            const upstream = upstreamStatus === 403 ? "blocked" : upstreamStatus === 429 ? "rate_limited" : "unavailable";
            res.status(timedOut ? 504 : 503).json({
                status: "degraded",
                message: timedOut ? "Satoru Anime API upstream timed out" : "Satoru Anime API upstream is unavailable",
                upstream,
                ...(upstreamStatus ? { upstreamStatus } : {})
            });
        }
    };
}

app.get("/api/health", createHealthCheck());

// API Documentation
app.use("/docs", swaggerUi.serve, swaggerUi.setup(apiDocs));

// API routes
app.use("/api", apiRoutes);

// Error handling for 404
app.use((req, res) => {
    res.status(404).json({
        success: false,
        error: "Not Found"
    });
});

// Handle errors from middleware such as malformed JSON bodies.
app.use((err, req, res, next) => {
    console.error(err);
    if (res.headersSent) {
        return next(err);
    }
    res.status(err.status || err.statusCode || 500).json({
        success: false,
        error: err.message || "Internal Server Error"
    });
});

// Only listen when this file is executed directly. Importing the app for tests
// or serverless hosting must not open a port.
if (require.main === module && process.env.NODE_ENV !== "production") {
    app.listen(PORT, "0.0.0.0", () => {
        console.log(`Server is running on port ${PORT}`);
    });
}

module.exports = app;
module.exports.createHealthCheck = createHealthCheck;

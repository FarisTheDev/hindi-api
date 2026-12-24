const express = require("express");
const cors = require("cors");
const swaggerUi = require("swagger-ui-express");
const apiDocs = require("./api-docs.json");
const apiRoutes = require("./api");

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
app.get("/api/health", healthCheck);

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

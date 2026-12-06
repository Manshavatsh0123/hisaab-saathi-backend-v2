const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const compression = require("compression");
const cookieParser = require('cookie-parser');
const supabase = require("./config/supabase");
const globalHandler = require("./middleware/error.middleware");
const { apiRateLimit } = require("./middleware/rate-limit.middleware");

const app = express();
const authRoutes = require("./routes/auth.routes");
const adminRoutes = require("./routes/admin.routes");
const customerRoutes = require("./routes/customer.routes");
const accountRoutes = require("./routes/account.routes");
const paymentRoutes = require("./routes/payment.routes");
const notificationRoutes = require("./routes/notification.routes");
const customerPortalRoutes = require("./routes/customer.portal.routes");

const staffRoutes = require("./routes/staff.routes");

app.use(helmet());
app.use(cookieParser());
// Gzip all JSON responses — reduces transfer size 60-80% for typical API payloads.
app.use(compression());


const allowedOrigins = (
  process.env.CLIENT_URLS || ""
)
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      // Allow requests without an Origin header,
      // such as server-to-server requests.
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      return callback(
        new Error(`Origin not allowed by CORS: ${origin}`)
      );
    },
    credentials: true,
    methods: [
      "GET",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "OPTIONS",
    ],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "Accept",
      "Idempotency-Key",
    ],
  })
);


app.use(express.json());
app.use(express.urlencoded({ extended: true }));

if (process.env.NODE_ENV === "development") {
    app.use(morgan("dev"));
}

// Per-request timing log. Overhead: one hrtime call and one comparison
// per request. Logs every request slower than 200 ms so slow endpoints
// are visible in production logs without drowning them.
app.use((req, res, next) => {
    const start = process.hrtime.bigint();
    res.on("finish", () => {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        if (ms > 200) {
            // eslint-disable-next-line no-console
            console.log(
                `[TIMING] ${req.method} ${req.originalUrl} -> ${res.statusCode} took ${ms.toFixed(0)}ms`
            );
        }
    });
    next();
});

// Also log admin API timings regardless of threshold, at info level
// through the shared logger, so before/after numbers can be measured.
const timingLogger = require("./utils/logger");
app.use("/api", (req, res, next) => {
    const start = process.hrtime.bigint();
    res.on("finish", () => {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        if (req.originalUrl.startsWith("/api/admin") || req.originalUrl.startsWith("/api/auth")) {
            timingLogger.info("TIMING", `${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(0)}ms`);
        }
    });
    next();
});

app.use("/api", apiRateLimit);

// Auth routes
app.use("/api/auth", authRoutes);

// Admin routes
app.use("/api/admin", adminRoutes);

// Customer routes
app.use("/api/customers", customerRoutes);

// Customer portal routes
app.use("/api/customer", customerPortalRoutes);

//Account routes
app.use("/api", accountRoutes);

// Payment routes
app.use("/api", paymentRoutes);

// staff routes
app.use("/api/staff", staffRoutes);

// Notification routes
app.use(
    "/api/admin/notifications",
    notificationRoutes
);

app.get("/api/health", (req, res) => {
    res.status(200).json({
        success: true,
        message: "HisaabSaathi API is running",
    });
});

app.get("/api/health/database", async (req, res) => {
    try {
        const { error } = await supabase
            .from("profiles")
            .select("id")
            .limit(1);

        if (error) {
            return res.status(500).json({
                success: false,
                message: error.message,
            });
        }

        return res.status(200).json({
            success: true,
            message: "Supabase connected successfully",
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
});

// Global error handler – must be last, after all routes.
app.use(globalHandler);

module.exports = app;
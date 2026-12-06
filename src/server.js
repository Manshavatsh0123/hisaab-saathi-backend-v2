require("dotenv").config();
require("./config/env");   // validate required env vars before anything else

const app = require("./app");
const adminService = require("./services/admin.service");

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`HisaabSaathi API running on port ${PORT}`);

  // Warm the dashboard summary cache so the first admin dashboard load
  // is served from memory instead of recomputing 4 aggregate queries.
  // Best-effort: a failure here only means the next call computes live.
  const warmSummary = () =>
    adminService
      .getDashboardSummaryWithMeta()
      .then(({ refilled }) => {
        // Log only when a real refill happened — not on every 25 s tick
        // when the cache was still fresh.
        if (refilled) console.log("[WARMUP] dashboard summary cache filled");
      })
      .catch((err) =>
        console.warn("[WARMUP] dashboard summary pre-compute skipped:", err?.message)
      );

  warmSummary();

  // Re-warm every 25 s (cache TTL is 30 s) so the summary is always hot
  // and the first call after any idle period is still served from cache.
  // unref() lets the process exit without waiting for this timer.
  const timer = setInterval(warmSummary, 25_000);
  timer.unref();
});

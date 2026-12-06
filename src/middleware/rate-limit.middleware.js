'use strict';
/**
 * rate-limit.middleware.js
 *
 * In-memory or Redis-backed rate limiters.
 *
 *   loginRateLimit  – Protects all three login endpoints.
 *                     5 attempts per IP per 15 minutes.
 *
 *   apiRateLimit    – General API-wide limiter.
 *                     100 requests per IP per minute.
 *
 * Shared store
 * ────────────
 * When REDIS_URL is set, counters live in Redis.
 *   - Shared across every server instance.
 *   - Survive application restarts.
 *   - Atomic INCR + PEXPIRE via a Lua script.
 *
 * When REDIS_URL is not set, an in-process Map is used (zero deps).
 * This is correct for local development and single-instance deploys.
 *
 * Failure policy — FAIL-OPEN with per-instance fallback
 * ──────────────────────────────────────────────────────
 * If Redis becomes unavailable, every hit falls back to the in-process
 * MemoryStore for that request.  Rate limiting is never silently
 * disabled.  An ERROR is logged (throttled to one per 30 s) so the
 * degradation is visible in production alerts.
 *
 * Response on limit exceeded:
 *   HTTP 429  { success: false, message: "…" }
 *   Retry-After header set to seconds remaining.
 */

const { hit } = require("../utils/rate-limit-store");

/**
 * @param {object} options
 * @param {number} options.windowMs
 * @param {number} options.max
 * @param {string} options.message
 * @param {string} options.prefix   – Key prefix to separate limiters in Redis.
 * @returns {import("express").RequestHandler}
 */
function createRateLimit({ windowMs, max, message, prefix }) {
  return async (req, res, next) => {
    const ip  = req.ip || req.socket?.remoteAddress || "unknown";
    const key = `${prefix}:${ip}`;

    const { count, resetAt } = await hit(key, windowMs);

    if (count > max) {
      const retryAfter = Math.ceil((resetAt - Date.now()) / 1000);
      res.set("Retry-After", String(retryAfter));
      return res.status(429).json({ success: false, message, retryAfter });
    }

    return next();
  };
}

// ─── Exported limiters ───────────────────────────────────────────────────────

const loginRateLimit = createRateLimit({
  windowMs: 15 * 60 * 1000,
  max:      5,
  prefix:   "rl:login",
  message:  "Too many login attempts. Please try again after 15 minutes.",
});

const apiRateLimit = createRateLimit({
  windowMs: 60 * 1000,
  max:      100,
  prefix:   "rl:api",
  message:  "Too many requests. Please slow down and try again shortly.",
});

module.exports = { loginRateLimit, apiRateLimit, createRateLimit };

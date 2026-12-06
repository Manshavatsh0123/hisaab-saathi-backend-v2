/**
 * error.middleware.js  –  Global error handler (globalHandler)
 *
 * Must be registered LAST in app.js, after all routes:
 *   app.use(globalHandler);
 *
 * Express identifies a 4-argument middleware as an error handler.
 * Every call to next(err) in controllers or other middleware ends up here.
 *
 * Flow
 * ────
 * 1. If err is an AppError (isOperational === true) it is a known,
 *    expected failure (bad input, not found, forbidden, etc.).
 *    Send its statusCode and message directly to the client.
 *
 * 2. If err is NOT operational it is an unexpected bug or crash.
 *    Log the full stack but return only a generic 500 message so
 *    implementation details are never leaked to the client.
 *
 * 3. Special cases handled before the generic check:
 *    - Supabase / JWT token errors  → 401
 *    - Joi ValidationError          → 400 with field details
 *    - Express 5 "body too large"   → 413
 *    - CORS errors from app.js      → 403
 *
 * Response envelope mirrors the existing convention:
 *   { success: false, message, errors? }
 */

const logger = require("../utils/logger");

// ─── helpers ─────────────────────────────────────────────────────────────────

function sendError(res, statusCode, message, errors) {
  const body = { success: false, message };
  if (errors && errors.length > 0) body.errors = errors;
  return res.status(statusCode).json(body);
}

// ─── globalHandler ────────────────────────────────────────────────────────────

// eslint-disable-next-line no-unused-vars
function globalHandler(err, req, res, next) {
  // Supabase returns errors with a code like "invalid_jwt" or similar.
  // Express-generated token/JWT errors carry err.name === "JsonWebTokenError".
  if (
    err.name === "JsonWebTokenError" ||
    err.name === "TokenExpiredError" ||
    err.code  === "invalid_jwt"
  ) {
    return sendError(res, 401, "Invalid or expired token");
  }

  // Joi validation errors (thrown by validateRequest middleware).
  if (err.name === "ValidationError" && err.details) {
    const errors = err.details.map((d) => ({
      field:   d.context?.key || "unknown",
      message: d.message.replace(/['"]/g, ""),
    }));
    return sendError(res, 400, "Validation failed", errors);
  }

  // Express 5 body-parser limit.
  if (err.type === "entity.too.large") {
    return sendError(res, 413, "Request body too large");
  }

  // CORS rejection thrown by app.js (new Error(`Origin not allowed…`)).
  if (err.message && err.message.startsWith("Origin not allowed by CORS")) {
    return sendError(res, 403, err.message);
  }

  // ── Operational errors (AppError) ─────────────────────────────────────────
  if (err.isOperational) {
    return sendError(res, err.statusCode, err.message, err.errors);
  }

  // ── Unexpected / programmer errors ────────────────────────────────────────
  // Log full stack so the developer can find the bug.
  logger.error("globalHandler", "Unhandled error:", err);

  // Never expose internals to the client in production.
  const message =
    process.env.NODE_ENV === "production"
      ? "An unexpected error occurred. Please try again later."
      : err.message;

  return sendError(res, 500, message);
}

module.exports = globalHandler;

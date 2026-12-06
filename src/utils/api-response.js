/**
 * api-response.js
 *
 * Two helpers used by every controller and middleware:
 *
 *   AppError  – an operational error with an HTTP status code.
 *               Thrown to signal a known failure (bad input, not found,
 *               forbidden). The global handler catches it and formats
 *               a JSON error response. Non-operational errors (bugs,
 *               crashes) fall through to the same handler but get a
 *               generic 500 message so internals are never leaked.
 *
 *   AppSuccess – a one-call wrapper that sends a consistent success
 *                envelope: { success, message, data, pagination? }.
 *                Controllers call AppSuccess(res, ...) and return;
 *                they never build the JSON manually.
 *
 * Both follow the existing convention: success:true / success:false,
 * CommonJS exports, no external dependencies.
 */

// ─── AppError ────────────────────────────────────────────────────────────────

class AppError extends Error {
  /**
   * @param {string} message   - Human-readable error description.
   * @param {number} statusCode - HTTP status (4xx client, 5xx server).
   * @param {object} [options]
   * @param {Array}  [options.errors] - Field-level validation details.
   */
  constructor(message, statusCode, options = {}) {
    super(message);

    this.statusCode  = statusCode;
    this.status      = `${statusCode}`.startsWith("4") ? "fail" : "error";
    this.isOperational = true;          // tells globalHandler this is known
    this.errors      = options.errors || [];

    Error.captureStackTrace(this, this.constructor);
  }
}

// ─── AppSuccess ───────────────────────────────────────────────────────────────

class AppSuccess {
  /**
   * Sends a JSON success response and ends the request.
   *
   * @param {import('express').Response} res
   * @param {object} options
   * @param {string} [options.message]    - Default "Success".
   * @param {*}      [options.data]       - Payload (object, array, etc.).
   * @param {number} [options.statusCode] - Default 200.
   * @param {object} [options.pagination] - Optional pagination meta.
   */
  constructor(res, { message = "Success", data = {}, statusCode = 200, pagination } = {}) {
    const body = {
      success: true,
      message,
      data,
    };

    if (pagination) {
      body.pagination = pagination;
    }

    return res.status(statusCode).json(body);
  }
}

module.exports = { AppError, AppSuccess };

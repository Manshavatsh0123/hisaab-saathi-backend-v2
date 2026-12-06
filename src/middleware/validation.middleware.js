/**
 * validation.middleware.js
 *
 * Two Joi-based Express middleware factories:
 *
 *   validateRequest(schema)  – validates and sanitises req.body
 *   validateQuery(schema)    – validates and sanitises req.query
 *
 * Both:
 *   - Collect all errors in one pass (abortEarly: false)
 *   - Strip unknown fields (allowUnknown: false, stripUnknown: true)
 *   - Apply Joi's type coercions (convert: true) so "1" becomes 1 for numbers
 *   - Forward AppError(400) on failure → caught by globalHandler
 *   - Replace req.body / req.query with the sanitised value on success
 */

const { AppError } = require("../utils/api-response");

const JOI_OPTIONS = {
  abortEarly:   false,
  allowUnknown: false,
  stripUnknown: true,
  convert:      true,
};

// ── validateRequest ────────────────────────────────────────────────────────

/**
 * Validates req.body against a Joi schema.
 * @param {import("joi").Schema} schema
 * @returns {import("express").RequestHandler}
 */
function validateRequest(schema) {
  return (req, res, next) => {
    const { error, value } = schema.validate(req.body, JOI_OPTIONS);

    if (error) {
      const appErr    = new AppError("Validation failed", 400);
      appErr.name     = "ValidationError";
      appErr.details  = error.details;
      return next(appErr);
    }

    req.body = value;
    return next();
  };
}

// ── validateQuery ──────────────────────────────────────────────────────────

/**
 * Validates req.query against a Joi schema.
 * Coerces string query-param values to their declared types (e.g. "1" → 1).
 * @param {import("joi").Schema} schema
 * @returns {import("express").RequestHandler}
 */
function validateQuery(schema) {
  return (req, res, next) => {
    const { error, value } = schema.validate(req.query, JOI_OPTIONS);

    if (error) {
      const appErr    = new AppError("Invalid query parameters", 400);
      appErr.name     = "ValidationError";
      appErr.details  = error.details;
      return next(appErr);
    }

    req.query = value;
    return next();
  };
}

// ── validateParams ──────────────────────────────────────────────────────────

/**
 * Validates req.params (route variables such as :customerId, :paymentId)
 * against a Joi schema. Route params arrive as strings; UUIDs are validated
 * here so a malformed ID is rejected with a clean 400 before it reaches the
 * service or the database.
 * @param {import("joi").Schema} schema
 * @returns {import("express").RequestHandler}
 */
function validateParams(schema) {
  return (req, res, next) => {
    const { error, value } = schema.validate(req.params, JOI_OPTIONS);

    if (error) {
      const appErr    = new AppError("Invalid route parameters", 400);
      appErr.name     = "ValidationError";
      appErr.details  = error.details;
      return next(appErr);
    }

    req.params = value;
    return next();
  };
}

module.exports = { validateRequest, validateQuery, validateParams };

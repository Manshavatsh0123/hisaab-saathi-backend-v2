/**
 * logger.js
 *
 * Thin wrapper around console so every log line carries:
 *   - timestamp
 *   - severity label (INFO / WARN / ERROR)
 *   - optional context tag, e.g. logger.info("Auth", "login attempt")
 *
 * In production only WARN and ERROR are printed (avoids leaking
 * request details). In development all levels are printed.
 *
 * Usage:
 *   const logger = require("../utils/logger");
 *   logger.info("CustomerController", "created customer", customerId);
 *   logger.warn("Auth", "repeated failed login for", username);
 *   logger.error("Payment", "DB insert failed", error);
 */

const IS_PROD = process.env.NODE_ENV === "production";

function timestamp() {
  return new Date().toISOString();
}

function format(level, context, ...args) {
  return [`[${timestamp()}] [${level}] [${context}]`, ...args];
}

const logger = {
  /**
   * Informational – development only.
   * @param {string} context  Short label, e.g. "Auth" or "Payment".
   * @param {...*}   args     Values passed straight to console.log.
   */
  info(context, ...args) {
    if (!IS_PROD) {
      console.log(...format("INFO", context, ...args));
    }
  },

  /**
   * Warning – always printed.
   */
  warn(context, ...args) {
    console.warn(...format("WARN", context, ...args));
  },

  /**
   * Error – always printed. Pass the Error object as the last argument
   * so the stack trace is preserved.
   */
  error(context, ...args) {
    console.error(...format("ERROR", context, ...args));
  },
};

module.exports = logger;

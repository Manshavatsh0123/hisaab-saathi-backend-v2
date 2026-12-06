/**
 * admin.validator.js
 * Joi schemas for admin management endpoints.
 * Covers body, query and route-param validation for every admin API.
 */
const Joi = require("joi");

// ── Re-usable primitives ───────────────────────────────────────────────────

// Standard pagination query params (shared across list endpoints)
const paginationSchema = {
  page:  Joi.number().integer().min(1).default(1).messages({
    "number.integer": "Page must be a whole number",
    "number.min":     "Page must be at least 1",
  }),
  limit: Joi.number().integer().min(1).max(100).default(20).messages({
    "number.integer": "Limit must be a whole number",
    "number.min":     "Limit must be at least 1",
    "number.max":     "Limit must not exceed 100",
  }),
};

// A UUID param (Supabase uses UUID v4 primary keys)
const uuidParam = Joi.string().uuid({ version: ["uuidv4"] }).messages({
  "string.guid": "ID must be a valid UUID",
  "any.required": "ID is required",
});

// ── Password reset ─────────────────────────────────────────────────────────

/**
 * Used by both /admin/staff/:id/password and /admin/customers/:id/password
 * Min 6 matches existing customer/staff creation rules.
 * Max 72 is bcrypt's effective limit (Supabase Auth handles hashing).
 */
const resetPasswordSchema = Joi.object({
  new_password: Joi.string().min(6).max(72).required().messages({
    "string.min":   "Password must be at least 6 characters",
    "string.max":   "Password must not exceed 72 characters",
    "string.empty": "New password is required",
    "any.required": "New password is required",
  }),
});

// ── Staff list query ───────────────────────────────────────────────────────

const listStaffQuerySchema = Joi.object({
  ...paginationSchema,
  search: Joi.string().trim().max(100).optional().allow(""),
  status: Joi.string().valid("ACTIVE", "INACTIVE").optional().messages({
    "any.only": "Status must be ACTIVE or INACTIVE",
  }),
});

// ── Create staff body ──────────────────────────────────────────────────────

const createStaffSchema = Joi.object({
  full_name: Joi.string().trim().min(2).max(100).required().messages({
    "string.min":   "Full name must be at least 2 characters",
    "any.required": "Full name is required",
  }),
  username: Joi.string().trim().lowercase().min(3).max(50)
    .pattern(/^[a-z0-9._-]+$/).required().messages({
      "string.pattern.base": "Username may contain letters, numbers, dot, underscore and hyphen only",
      "string.min":          "Username must be at least 3 characters",
      "any.required":        "Username is required",
    }),
  phone: Joi.string().trim().pattern(/^\d{10}$/).optional().allow("", null).messages({
    "string.pattern.base": "Phone must be a 10-digit number",
  }),
  password: Joi.string().min(6).max(72).required().messages({
    "string.min":   "Password must be at least 6 characters",
    "any.required": "Password is required",
  }),
});

// ── Collections list query ─────────────────────────────────────────────────

const listCollectionsQuerySchema = Joi.object({
  ...paginationSchema,
  status: Joi.string()
    .valid("APPROVED", "PENDING", "REJECTED", "REVERSED")
    .optional()
    .messages({
      "any.only": "Status must be APPROVED, PENDING, REJECTED or REVERSED",
    }),
});

// ── Recent activity query (limit only) ────────────────────────────────────

const recentActivityQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(50).default(10).messages({
    "number.integer": "Limit must be a whole number",
    "number.min":     "Limit must be at least 1",
    "number.max":     "Limit must not exceed 50",
  }),
});

// ── Notifications list query ───────────────────────────────────────────────

const listNotificationsQuerySchema = Joi.object({
  ...paginationSchema,
  unread_only: Joi.boolean().optional().messages({
    "boolean.base": "unread_only must be true or false",
  }),
});

// ── Payment history query ──────────────────────────────────────────────────

const paymentHistoryQuerySchema = Joi.object({
  ...paginationSchema,
  status: Joi.string()
    .valid("APPROVED", "PENDING", "REJECTED", "REVERSED")
    .optional()
    .messages({
      "any.only": "Status must be APPROVED, PENDING, REJECTED or REVERSED",
    }),
});

// ── Audit log query ────────────────────────────────────────────────────────

const AUDIT_ACTIONS = [
  "USER_LOGIN","USER_LOGOUT",
  "CUSTOMER_CREATE","CUSTOMER_STATUS_CHANGE","CUSTOMER_PASSWORD_RESET",
  "ACCOUNT_CREATE",
  "STAFF_CREATE","STAFF_STATUS_CHANGE","STAFF_PASSWORD_RESET",
  "PAYMENT_SUBMIT","PAYMENT_APPROVE","PAYMENT_REJECT","PAYMENT_REVERSE",
];

const auditLogsQuerySchema = Joi.object({
  ...paginationSchema,
  action:      Joi.string().valid(...AUDIT_ACTIONS).optional(),
  actor_id:    Joi.string().uuid({ version: ["uuidv4"] }).optional(),
  entity_type: Joi.string().trim().max(50).optional(),
  entity_id:   Joi.string().uuid({ version: ["uuidv4"] }).optional(),
  since:       Joi.string().isoDate().optional().messages({
    "string.isoDate": "since must be a valid ISO date",
  }),
  until:       Joi.string().isoDate().optional().messages({
    "string.isoDate": "until must be a valid ISO date",
  }),
});

module.exports = {
  resetPasswordSchema,
  listStaffQuerySchema,
  createStaffSchema,
  listCollectionsQuerySchema,
  recentActivityQuerySchema,
  listNotificationsQuerySchema,
  paymentHistoryQuerySchema,
  auditLogsQuerySchema,
  uuidParam,
};

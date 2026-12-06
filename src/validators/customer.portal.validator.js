/**
 * customer.portal.validator.js
 *
 * Joi schemas for the customer self-service portal.
 * All protected fields (role, user_id, customer_id, balance, status, etc.)
 * are backend-controlled and are never accepted from the customer.
 */
const Joi = require("joi");

// ── Re-usable UUID schema ──────────────────────────────────────────────────

const uuidSchema = Joi.string().uuid({ version: ["uuidv4"] });

// ── Route param schemas ────────────────────────────────────────────────────

/** :accountId route param */
const accountIdParamSchema = Joi.object({
  accountId: uuidSchema.required().messages({
    "string.guid":  "Account ID must be a valid UUID",
    "any.required": "Account ID is required",
  }),
});

/** :paymentId route param */
const paymentIdParamSchema = Joi.object({
  paymentId: uuidSchema.required().messages({
    "string.guid":  "Payment ID must be a valid UUID",
    "any.required": "Payment ID is required",
  }),
});

/** :notificationId route param */
const notificationIdParamSchema = Joi.object({
  notificationId: uuidSchema.required().messages({
    "string.guid":  "Notification ID must be a valid UUID",
    "any.required": "Notification ID is required",
  }),
});

// ── Query param schemas ────────────────────────────────────────────────────

const paginationSchema = {
  page:  Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
};

/** GET /api/customer/accounts/:accountId/payments query */
const accountPaymentsQuerySchema = Joi.object({
  ...paginationSchema,
  status: Joi.string()
    .valid("PENDING", "APPROVED", "REJECTED", "REVERSED")
    .optional()
    .messages({ "any.only": "Status must be PENDING, APPROVED, REJECTED or REVERSED" }),
});

/** GET /api/customer/accounts query */
const accountsQuerySchema = Joi.object({
  status: Joi.string()
    .valid("ACTIVE", "INACTIVE")
    .optional()
    .messages({ "any.only": "Status must be ACTIVE or INACTIVE" }),
});

/** GET /api/customer/notifications query */
const notificationsQuerySchema = Joi.object({
  ...paginationSchema,
  unread_only: Joi.boolean().optional(),
});

module.exports = {
  accountIdParamSchema,
  paymentIdParamSchema,
  notificationIdParamSchema,
  accountPaymentsQuerySchema,
  accountsQuerySchema,
  notificationsQuerySchema,
};

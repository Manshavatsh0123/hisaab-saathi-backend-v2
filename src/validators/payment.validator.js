/**
 * payment.validator.js
 * Joi schemas for payment / collection endpoints.
 */
const Joi = require("joi");

// ADMIN direct collection
const addAdminCollectionSchema = Joi.object({
  amount:           Joi.number().positive().required().messages({
    "number.positive": "Amount must be greater than 0",
    "any.required":    "Amount is required",
  }),
  payment_date:     Joi.string().isoDate().required().messages({
    "string.isoDate": "Payment date must be a valid ISO date (YYYY-MM-DD)",
    "any.required":   "Payment date is required",
  }),
  reference_number: Joi.string().trim().max(100).optional().allow("", null),
  notes:            Joi.string().trim().max(500).optional().allow("", null),
});

// STAFF collection submission
const submitStaffCollectionSchema = Joi.object({
  customer_id:  Joi.string().uuid().required().messages({
    "string.guid": "Customer ID must be a valid UUID",
    "any.required": "Customer ID is required",
  }),
  account_id:   Joi.string().uuid().required().messages({
    "string.guid": "Account ID must be a valid UUID",
    "any.required": "Account ID is required",
  }),
  amount:       Joi.number().positive().precision(2).required().messages({
    "number.positive":  "Amount must be greater than 0",
    "number.precision": "Amount must have at most 2 decimal places",
    "any.required":     "Amount is required",
  }),
  payment_date: Joi.string().isoDate().required().messages({
    "string.isoDate": "Payment date must be a valid ISO date (YYYY-MM-DD)",
    "any.required":   "Payment date is required",
  }),
  // Optional fields — staff may add a reference or note at submission time
  reference_number: Joi.string().trim().max(100).optional().allow("", null),
  notes:            Joi.string().trim().max(500).optional().allow("", null),
});

// ADMIN reject
const rejectCollectionSchema = Joi.object({
  rejection_reason: Joi.string().trim().min(5).max(500).required().messages({
    "string.min":  "Rejection reason must be at least 5 characters",
    "any.required": "Rejection reason is required",
  }),
});

// ADMIN reverse
const reverseCollectionSchema = Joi.object({
  reversal_reason: Joi.string().trim().min(5).max(500).required().messages({
    "string.min":  "Reversal reason must be at least 5 characters",
    "any.required": "Reversal reason is required",
  }),
});

// ADMIN update staff status
const updateStaffStatusSchema = Joi.object({
  status: Joi.string().valid("ACTIVE", "INACTIVE").required().messages({
    "any.only":    "Status must be ACTIVE or INACTIVE",
    "any.required": "Status is required",
  }),
});

module.exports = {
  addAdminCollectionSchema,
  submitStaffCollectionSchema,
  rejectCollectionSchema,
  reverseCollectionSchema,
  updateStaffStatusSchema,
};

/**
 * account.validator.js
 * Joi schemas for customer account endpoints.
 */
const Joi = require("joi");

const createAccountSchema = Joi.object({
  account_number:    Joi.string().trim().min(1).max(50).required(),
  scheme:            Joi.string().trim().min(1).max(100).required(),
  account_name:      Joi.string().trim().min(1).max(100).required(),
  collection_amount: Joi.number().positive().required().messages({
    "number.positive": "Collection amount must be greater than 0",
    "any.required":    "Collection amount is required",
  }),
  frequency:         Joi.string()
    .valid("DAILY", "WEEKLY", "MONTHLY").required().messages({
      "any.only": "Frequency must be DAILY, WEEKLY or MONTHLY",
    }),
  start_date:        Joi.string().isoDate().required().messages({
    "string.isoDate": "Start date must be a valid ISO date (YYYY-MM-DD)",
  }),
  maturity_date:     Joi.string().isoDate().optional().allow("", null).messages({
    "string.isoDate": "Maturity date must be a valid ISO date (YYYY-MM-DD)",
  }),
  previous_paid:     Joi.number().min(0).optional().default(0),
});

module.exports = { createAccountSchema };

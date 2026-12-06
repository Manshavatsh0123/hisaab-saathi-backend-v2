/**
 * customer.validator.js
 * Joi schemas for customer management endpoints.
 */
const Joi = require("joi");

// ADMIN: create a customer + their login account
const createCustomerSchema = Joi.object({
  full_name:       Joi.string().trim().min(2).max(100).required(),
  phone:           Joi.string().trim().pattern(/^\d{10}$/).required().messages({
    "string.pattern.base": "Phone must be a 10-digit number",
  }),
  alternate_phone: Joi.string().trim().pattern(/^\d{10}$/).optional().allow("", null).messages({
    "string.pattern.base": "Alternate phone must be a 10-digit number",
  }),
  aadhaar_number:  Joi.string().trim().pattern(/^\d{12}$/).optional().allow("", null).messages({
    "string.pattern.base": "Aadhaar must be 12 digits",
  }),
  pan_number:      Joi.string().trim().uppercase()
    .pattern(/^[A-Z]{5}[0-9]{4}[A-Z]$/).optional().allow("", null).messages({
      "string.pattern.base": "PAN must be in format ABCDE1234F",
    }),
  nominee_name:    Joi.string().trim().min(2).max(100).optional().allow("", null),
  username:        Joi.string().trim().lowercase().min(3).max(50)
    .pattern(/^[a-z0-9._-]+$/).required().messages({
      "string.pattern.base": "Username may contain letters, numbers, dot, underscore and hyphen only",
    }),
  password:        Joi.string().min(6).max(72).required(),
});

module.exports = { createCustomerSchema };

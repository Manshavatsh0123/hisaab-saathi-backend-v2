/**
 * auth.validator.js
 * Joi schemas for authentication endpoints.
 */
const Joi = require("joi");

const loginSchema = Joi.object({
  // tlds: { allow: false } — accept any TLD, including synthetic ones
  // such as @hisaabsaathi.local that the app generates for staff users.
  email:    Joi.string().email({ tlds: { allow: false } }).required().messages({
    "string.email":   "Please provide a valid email address",
    "any.required":   "Email is required",
  }),
  password: Joi.string().min(1).required().messages({
    "string.empty":  "Password is required",
    "any.required":  "Password is required",
  }),
});

const customerLoginSchema = Joi.object({
  username: Joi.string().trim().lowercase().min(3).required().messages({
    "string.min":    "Username must be at least 3 characters",
    "any.required":  "Username is required",
  }),
  password: Joi.string().min(1).required().messages({
    "string.empty":  "Password is required",
    "any.required":  "Password is required",
  }),
});

const refreshSchema = Joi.object({}).unknown(true); // body unused; token is in cookie

module.exports = { loginSchema, customerLoginSchema, refreshSchema };

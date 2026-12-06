/**
 * account.routes.js  — Admin account management
 *
 * POST /api/customers/:customerId/accounts
 * GET  /api/customers/:customerId/accounts/:accountId/summary
 *
 * Both are ADMIN-only. The service verifies the account belongs to
 * the specified customer (prevents cross-customer access via URL manipulation).
 */
const express = require("express");
const {
  createAccount,
  getAccountSummary,
} = require("../controllers/account.controller");
const { requireAuth } = require("../middleware/auth.middleware");
const requireRole = require("../middleware/role.middleware");
const {
  validateRequest,
  validateParams,
} = require("../middleware/validation.middleware");
const { createAccountSchema } = require("../validators/account.validator");
const { uuidParam } = require("../validators/admin.validator");

const Joi = require("joi");
const customerAccountParamSchema = Joi.object({
  customerId: uuidParam.required(),
  accountId:  uuidParam.required(),
});
const customerIdParamSchema = Joi.object({
  customerId: uuidParam.required(),
});

const router = express.Router();

router.post(
  "/customers/:customerId/accounts",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(customerIdParamSchema),
  validateRequest(createAccountSchema),
  createAccount
);

router.get(
  "/customers/:customerId/accounts/:accountId/summary",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(customerAccountParamSchema),
  getAccountSummary
);

module.exports = router;

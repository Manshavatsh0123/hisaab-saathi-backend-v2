/**
 * customer.routes.js  — Admin-only customer management
 *
 * All routes: authenticate → authorize ADMIN → validate → controller
 *
 * GET  /api/customers/           – list customers (paginated, searchable)
 * POST /api/customers/           – create customer + login account
 * GET  /api/customers/:customerId – customer detail + accounts
 */
const express = require("express");
const {
  createCustomer,
  getCustomerDetails,
  listCustomers,
} = require("../controllers/customer.controller");
const { requireAuth } = require("../middleware/auth.middleware");
const requireRole = require("../middleware/role.middleware");
const {
  validateRequest,
  validateParams,
} = require("../middleware/validation.middleware");
const { createCustomerSchema } = require("../validators/customer.validator");
const { uuidParam } = require("../validators/admin.validator");

const Joi = require("joi");
const customerIdParamSchema = Joi.object({ customerId: uuidParam.required() });

const router = express.Router();

// All customer management is ADMIN-only
router.get(
  "/",
  requireAuth,
  requireRole("ADMIN"),
  listCustomers
);

router.post(
  "/",
  requireAuth,
  requireRole("ADMIN"),
  validateRequest(createCustomerSchema),
  createCustomer
);

router.get(
  "/:customerId",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(customerIdParamSchema),
  getCustomerDetails
);

module.exports = router;

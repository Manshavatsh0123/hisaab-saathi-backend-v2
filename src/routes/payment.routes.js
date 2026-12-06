/**
 * payment.routes.js  — Admin payment/collection operations
 *
 * GET  /api/admin/collections               – list all (paginated, filterable)
 * GET  /api/admin/collections/:paymentId    – collection detail
 * POST /api/customers/:customerId/accounts/:accountId/payments  – admin direct collection
 * GET  /api/customers/:customerId/accounts/:accountId/payments  – payment history
 *
 * All are ADMIN-only.
 * GET endpoints include query param validation.
 * POST includes body validation.
 * The service layer verifies account ownership (account.customer_id = customerId).
 */
const express = require("express");
const {
  addAdminCollection,
  getPaymentHistory,
  getAdminCollections,
  getAdminCollectionDetails,
} = require("../controllers/payment.controller");
const { requireAuth } = require("../middleware/auth.middleware");
const requireRole = require("../middleware/role.middleware");
const {
  validateRequest,
  validateQuery,
  validateParams,
} = require("../middleware/validation.middleware");
const {
  addAdminCollectionSchema,
} = require("../validators/payment.validator");
const {
  listCollectionsQuerySchema,
  paymentHistoryQuerySchema,
  uuidParam,
} = require("../validators/admin.validator");

const Joi = require("joi");
const paymentIdParamSchema = Joi.object({ paymentId: uuidParam.required() });
const customerAccountParamSchema = Joi.object({
  customerId: uuidParam.required(),
  accountId:  uuidParam.required(),
});

const router = express.Router();

// Admin collection list (paginated, filterable by status)
router.get(
  "/admin/collections",
  requireAuth,
  requireRole("ADMIN"),
  validateQuery(listCollectionsQuerySchema),
  getAdminCollections
);

// Admin collection detail (UUID validated here AND in service)
router.get(
  "/admin/collections/:paymentId",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(paymentIdParamSchema),
  getAdminCollectionDetails
);

// Admin direct collection (immediately APPROVED)
router.post(
  "/customers/:customerId/accounts/:accountId/payments",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(customerAccountParamSchema),
  validateRequest(addAdminCollectionSchema),
  addAdminCollection
);

// Admin: payment history for a specific account
router.get(
  "/customers/:customerId/accounts/:accountId/payments",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(customerAccountParamSchema),
  validateQuery(paymentHistoryQuerySchema),
  getPaymentHistory
);

module.exports = router;

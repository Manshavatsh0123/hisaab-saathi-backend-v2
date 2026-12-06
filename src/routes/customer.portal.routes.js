/**
 * customer.portal.routes.js  — Customer self-service portal
 *
 * All routes: requireAuth → requireRole("CUSTOMER") → [validation] → controller
 * Ownership is enforced in every service via req.user.id.
 *
 * GET  /api/customer/me
 * GET  /api/customer/accounts
 * GET  /api/customer/accounts/:accountId
 * GET  /api/customer/accounts/:accountId/payments
 * GET  /api/customer/payments/:paymentId
 * GET  /api/customer/dashboard/summary
 * GET  /api/customer/notifications
 * PATCH /api/customer/notifications/:notificationId/read
 */
const express = require("express");
const {
  getCustomerMe,
  getCustomerAccounts,
  getCustomerAccountDetails,
  getCustomerAccountPayments,
  getCustomerPaymentDetails,
  getCustomerDashboardSummary,
  getCustomerNotifications,
  markCustomerNotificationRead,
} = require("../controllers/customer.controller");
const { requireAuth } = require("../middleware/auth.middleware");
const requireRole = require("../middleware/role.middleware");
const {
  validateQuery,
  validateParams,
} = require("../middleware/validation.middleware");
const {
  accountIdParamSchema,
  paymentIdParamSchema,
  notificationIdParamSchema,
  accountPaymentsQuerySchema,
  accountsQuerySchema,
  notificationsQuerySchema,
} = require("../validators/customer.portal.validator");

const router = express.Router();

// ── Profile ───────────────────────────────────────────────────────────────────
router.get(
  "/me",
  requireAuth,
  requireRole("CUSTOMER"),
  getCustomerMe
);

// ── Accounts ──────────────────────────────────────────────────────────────────
router.get(
  "/accounts",
  requireAuth,
  requireRole("CUSTOMER"),
  validateQuery(accountsQuerySchema),
  getCustomerAccounts
);

router.get(
  "/accounts/:accountId",
  requireAuth,
  requireRole("CUSTOMER"),
  validateParams(accountIdParamSchema),
  getCustomerAccountDetails
);

router.get(
  "/accounts/:accountId/payments",
  requireAuth,
  requireRole("CUSTOMER"),
  validateParams(accountIdParamSchema),
  validateQuery(accountPaymentsQuerySchema),
  getCustomerAccountPayments
);

// ── Payments ──────────────────────────────────────────────────────────────────
router.get(
  "/payments/:paymentId",
  requireAuth,
  requireRole("CUSTOMER"),
  validateParams(paymentIdParamSchema),
  getCustomerPaymentDetails
);

// ── Dashboard ─────────────────────────────────────────────────────────────────
router.get(
  "/dashboard/summary",
  requireAuth,
  requireRole("CUSTOMER"),
  getCustomerDashboardSummary
);

// ── Notifications ─────────────────────────────────────────────────────────────
router.get(
  "/notifications",
  requireAuth,
  requireRole("CUSTOMER"),
  validateQuery(notificationsQuerySchema),
  getCustomerNotifications
);

router.patch(
  "/notifications/:notificationId/read",
  requireAuth,
  requireRole("CUSTOMER"),
  validateParams(notificationIdParamSchema),
  markCustomerNotificationRead
);

module.exports = router;

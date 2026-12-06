/**
 * admin.routes.js  — Admin-only operations
 *
 * Collection workflow:
 *   POST  /api/admin/collections/:paymentId/approve    – approve PENDING
 *   POST  /api/admin/collections/:paymentId/reject     – reject PENDING
 *   POST  /api/admin/collections/:paymentId/reverse    – reverse APPROVED
 *
 * Staff management:
 *   GET   /api/admin/staff                – list all staff (search, filter, paginate)
 *   GET   /api/admin/staff/:staffId       – staff detail
 *   PATCH /api/admin/staff/:staffId/status – activate / deactivate
 *   PATCH /api/admin/staff/:staffId/password – reset staff password
 *
 * Customer password reset:
 *   PATCH /api/admin/customers/:customerId/password
 *
 * Dashboard:
 *   GET /api/admin/dashboard/summary
 *   GET /api/admin/dashboard/recent-collections
 *   GET /api/admin/dashboard/recent-notifications
 *
 * Notes:
 *   - /api/admin/notifications/* is in notification.routes.js
 *   - Every GET with query params has validateQuery (fail-fast, clean values)
 *   - Every mutating route has validateRequest on the body
 *   - All routes require authenticate + authorize("ADMIN")
 */
const express = require("express");
const {
  approveAdminCollection,
  rejectAdminCollection,
  reversePayment,
  getAdminStaff,
  getAdminStaffDetails,
  updateAdminStaffStatus,
  getAdminDashboardSummary,
  getAdminRecentCollections,
  getAdminRecentNotifications,
  resetStaffPassword,
  resetCustomerPassword,
  getAuditHistory,
} = require("../controllers/admin.controller");
const { requireAuth } = require("../middleware/auth.middleware");
const requireRole = require("../middleware/role.middleware");
const {
  validateRequest,
  validateQuery,
  validateParams,
} = require("../middleware/validation.middleware");
const {
  rejectCollectionSchema,
  reverseCollectionSchema,
  updateStaffStatusSchema,
} = require("../validators/payment.validator");
const {
  resetPasswordSchema,
  listStaffQuerySchema,
  recentActivityQuerySchema,
  auditLogsQuerySchema,
  uuidParam,
} = require("../validators/admin.validator");
const { createStaffSchema } = require("../validators/admin.validator");

const Joi = require("joi");

// UUID param schemas for admin routes
const paymentIdParamSchema = Joi.object({
  paymentId: uuidParam.required(),
});
const staffIdParamSchema = Joi.object({
  staffId: uuidParam.required(),
});
const customerIdParamSchema = Joi.object({
  customerId: uuidParam.required(),
});

const router = express.Router();

// ── Collection approval workflow ──────────────────────────────────────────────

router.post(
  "/collections/:paymentId/approve",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(paymentIdParamSchema),
  approveAdminCollection
);

router.post(
  "/collections/:paymentId/reject",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(paymentIdParamSchema),
  validateRequest(rejectCollectionSchema),
  rejectAdminCollection
);

router.post(
  "/collections/:paymentId/reverse",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(paymentIdParamSchema),
  validateRequest(reverseCollectionSchema),
  reversePayment
);

// ── Staff management ──────────────────────────────────────────────────────────

router.get(
  "/staff",
  requireAuth,
  requireRole("ADMIN"),
  validateQuery(listStaffQuerySchema),
  getAdminStaff
);

router.get(
  "/staff/:staffId",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(staffIdParamSchema),
  getAdminStaffDetails
);

router.patch(
  "/staff/:staffId/status",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(staffIdParamSchema),
  validateRequest(updateStaffStatusSchema),
  updateAdminStaffStatus
);

router.patch(
  "/staff/:staffId/password",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(staffIdParamSchema),
  validateRequest(resetPasswordSchema),
  resetStaffPassword
);

// ── Customer password reset ───────────────────────────────────────────────────

router.patch(
  "/customers/:customerId/password",
  requireAuth,
  requireRole("ADMIN"),
  validateParams(customerIdParamSchema),
  validateRequest(resetPasswordSchema),
  resetCustomerPassword
);

// ── Dashboard ─────────────────────────────────────────────────────────────────

router.get(
  "/dashboard/summary",
  requireAuth,
  requireRole("ADMIN"),
  getAdminDashboardSummary
);

router.get(
  "/dashboard/recent-collections",
  requireAuth,
  requireRole("ADMIN"),
  validateQuery(recentActivityQuerySchema),
  getAdminRecentCollections
);

router.get(
  "/dashboard/recent-notifications",
  requireAuth,
  requireRole("ADMIN"),
  validateQuery(recentActivityQuerySchema),
  getAdminRecentNotifications
);

// ── Audit history ─────────────────────────────────────────────────────────────
// Admin-only. Returns paginated, filterable audit records.
// Sensitive metadata (passwords, tokens) is never stored — service enforces this.
router.get(
  "/audit",
  requireAuth,
  requireRole("ADMIN"),
  validateQuery(auditLogsQuerySchema),
  getAuditHistory
);

module.exports = router;

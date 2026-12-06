/**
 * staff.routes.js
 *
 * Staff management (ADMIN only) + Staff self-service (STAFF only)
 *
 * ADMIN routes:
 *   POST /api/staff/            – create staff member
 *
 * STAFF routes:
 *   GET  /api/staff/dashboard/summary           – staff dashboard counts + amounts
 *   GET  /api/staff/dashboard/recent-collections – staff recent submissions
 *   GET  /api/staff/customers             – search customers
 *   GET  /api/staff/customers/:customerId – customer + account detail
 *   POST /api/staff/collections           – submit collection (→ PENDING)
 *   GET  /api/staff/collections           – own submitted collections
 *   GET  /api/staff/collections/:paymentId – own collection detail
 *
 * Security:
 *   - Staff sees ALL active customers (required for collection agents).
 *   - Staff can only manage collections they submitted (created_by = req.user.id in service).
 *   - Staff CANNOT approve, reject, or reverse any collection.
 *   - Admin cannot create staff with elevated role — service hardcodes role = "STAFF".
 */
const express = require("express");
const {
  createStaff,
  getStaffCustomers,
  getStaffCustomerDetails,
  submitStaffCollection,
  getStaffCollections,
  getStaffCollectionDetails,
  getStaffDashboardSummary,
  getStaffRecentCollections,
} = require("../controllers/staff.controller");
const { requireAuth } = require("../middleware/auth.middleware");
const requireRole = require("../middleware/role.middleware");
const {
  validateRequest,
  validateQuery,
  validateParams,
} = require("../middleware/validation.middleware");
const {
  submitStaffCollectionSchema,
} = require("../validators/payment.validator");
const {
  createStaffSchema,
  listCollectionsQuerySchema,
} = require("../validators/admin.validator");

// Staff customer-search query reuses the same pagination + search shape
const Joi = require("joi");
const staffCustomerQuerySchema = Joi.object({
  page:   Joi.number().integer().min(1).default(1),
  limit:  Joi.number().integer().min(1).max(100).default(20),
  search: Joi.string().trim().max(100).optional().allow(""),
});

// Staff dashboard recent-collections query — limit capped at 20 to match the
// service's hard clamp (getStaffRecentCollections), so schema and service agree.
const staffRecentCollectionsQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(20).default(10).messages({
    "number.integer": "Limit must be a whole number",
    "number.min":     "Limit must be at least 1",
    "number.max":     "Limit must not exceed 20",
  }),
});

// Route-param UUID validation — rejects malformed IDs at the route layer
// (defence-in-depth alongside the service's own UUID guard).
const customerIdParamSchema = Joi.object({
  customerId: Joi.string().uuid({ version: ["uuidv4"] }).required().messages({
    "string.guid":  "Customer ID must be a valid UUID",
    "any.required": "Customer ID is required",
  }),
});

const paymentIdParamSchema = Joi.object({
  paymentId: Joi.string().uuid({ version: ["uuidv4"] }).required().messages({
    "string.guid":  "Payment ID must be a valid UUID",
    "any.required": "Payment ID is required",
  }),
});

const router = express.Router();

// ── ADMIN: staff creation ────────────────────────────────────────────────────
router.post(
  "/",
  requireAuth,
  requireRole("ADMIN"),
  validateRequest(createStaffSchema),
  createStaff
);

// ── STAFF: dashboard ─────────────────────────────────────────────────────────
// Summary has no query params; counts/amounts are scoped to req.user.id in the service.
router.get(
  "/dashboard/summary",
  requireAuth,
  requireRole("STAFF"),
  getStaffDashboardSummary
);

// Recent collections: limit only (1–20, default 10). Matches the service cap.
router.get(
  "/dashboard/recent-collections",
  requireAuth,
  requireRole("STAFF"),
  validateQuery(staffRecentCollectionsQuerySchema),
  getStaffRecentCollections
);

// ── STAFF: customer search / view ────────────────────────────────────────────
router.get(
  "/customers",
  requireAuth,
  requireRole("STAFF"),
  validateQuery(staffCustomerQuerySchema),
  getStaffCustomers
);

router.get(
  "/customers/:customerId",
  requireAuth,
  requireRole("STAFF"),
  validateParams(customerIdParamSchema),
  getStaffCustomerDetails
);

// ── STAFF: collection submission and own history ─────────────────────────────
router.post(
  "/collections",
  requireAuth,
  requireRole("STAFF"),
  validateRequest(submitStaffCollectionSchema),
  submitStaffCollection
);

router.get(
  "/collections",
  requireAuth,
  requireRole("STAFF"),
  validateQuery(listCollectionsQuerySchema),
  getStaffCollections
);

router.get(
  "/collections/:paymentId",
  requireAuth,
  requireRole("STAFF"),
  validateParams(paymentIdParamSchema),
  getStaffCollectionDetails
);

module.exports = router;

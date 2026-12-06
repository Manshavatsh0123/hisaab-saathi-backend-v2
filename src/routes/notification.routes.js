/**
 * notification.routes.js
 * Mounted at /api/admin/notifications
 *
 * GET   /api/admin/notifications/                    – list (pending-linked, paginated)
 * PATCH /api/admin/notifications/:notificationId/read – mark read
 *
 * Both are ADMIN-only.
 * The service filters by recipient_id = req.user.id — an admin only sees their own.
 */
const express = require("express");
const {
  getAdminNotifications,
  markNotificationAsRead,
} = require("../controllers/notification.controller");
const { requireAuth } = require("../middleware/auth.middleware");
const requireRole = require("../middleware/role.middleware");
const { validateQuery } = require("../middleware/validation.middleware");
const { listNotificationsQuerySchema } = require("../validators/admin.validator");

const router = express.Router();

router.get(
  "/",
  requireAuth,
  requireRole("ADMIN"),
  validateQuery(listNotificationsQuerySchema),
  getAdminNotifications
);

router.patch(
  "/:notificationId/read",
  requireAuth,
  requireRole("ADMIN"),
  markNotificationAsRead
);

module.exports = router;

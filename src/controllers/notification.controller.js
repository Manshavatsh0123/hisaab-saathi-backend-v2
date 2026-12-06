/**
 * notification.controller.js
 *
 * HTTP layer only. Delegates to notification.service.js.
 */

const { AppSuccess } = require("../utils/api-response");
const notificationService = require("../services/notification.service");

// ─── Admin: list pending-linked notifications ─────────────────────────────────

async function getAdminNotifications(req, res, next) {
  try {
    const { unread_only, page, limit } = req.query;
    const result = await notificationService.getAdminNotifications(req.user.id, {
      unreadOnly: unread_only,
      page,
      limit,
    });
    return new AppSuccess(res, {
      message:    "Notifications fetched successfully",
      data:       { notifications: result.notifications },
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Admin: mark one notification read ───────────────────────────────────────

async function markNotificationAsRead(req, res, next) {
  try {
    const notification = await notificationService.markNotificationRead(
      req.params.notificationId,
      req.user.id
    );
    return new AppSuccess(res, {
      message: "Notification marked as read",
      data:    { notification },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { getAdminNotifications, markNotificationAsRead };

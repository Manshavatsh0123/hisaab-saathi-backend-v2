/**
 * notification.service.js
 *
 * Business logic for admin notifications.
 * No req/res. Throws AppError for expected failures.
 */

const supabase = require("../config/supabase");
const { AppError } = require("../utils/api-response");
const logger = require("../utils/logger");

// ─── getAdminNotifications ────────────────────────────────────────────────────

/**
 * Returns notifications for one admin user, filtered to only those
 * linked to still-pending payments (so resolved items fall off the list).
 *
 * @param {string} adminUserId
 * @param {{ unreadOnly, page, limit }} options
 * @returns {{ notifications, pagination }}
 */
async function getAdminNotifications(adminUserId, { unreadOnly = false, page = 1, limit = 20 }) {
  const pageNumber  = Math.max(Number.parseInt(page,  10) || 1, 1);
  const limitNumber = Math.min(Math.max(Number.parseInt(limit, 10) || 20, 1), 100);
  const from        = (pageNumber - 1) * limitNumber;
  const to          = from + limitNumber - 1;

  // Only show notifications for currently-pending payments
  const { data: pendingPayments, error: paymentsError } = await supabase
    .from("payments")
    .select("id")
    .eq("status", "PENDING");

  if (paymentsError) {
    logger.error("NotificationService.getAdminNotifications", "Pending fetch", paymentsError);
    throw new AppError("Failed to check pending payment statuses", 500);
  }

  const pendingIds = (pendingPayments || [])
    .map((p) => p.id)
    .filter(Boolean);

  if (pendingIds.length === 0) {
    return {
      notifications: [],
      pagination: { page: pageNumber, limit: limitNumber, total: 0, totalPages: 0 },
    };
  }

  let query = supabase
    .from("notifications")
    .select("id, recipient_id, payment_id, type, title, message, is_read, created_at", {
      count: "exact",
    })
    .eq("recipient_id", adminUserId)
    .in("payment_id", pendingIds)
    .order("created_at", { ascending: false });

  if (unreadOnly === true || String(unreadOnly) === "true") {
    query = query.eq("is_read", false);
  }

  const { data: notifications, error, count } = await query.range(from, to);

  if (error) {
    logger.error("NotificationService.getAdminNotifications", error);
    throw new AppError("Failed to fetch notifications", 500);
  }

  return {
    notifications: notifications || [],
    pagination: {
      page:       pageNumber,
      limit:      limitNumber,
      total:      count || 0,
      totalPages: Math.ceil((count || 0) / limitNumber),
    },
  };
}

// ─── markNotificationRead ────────────────────────────────────────────────────

/**
 * @param {string} notificationId
 * @param {string} adminUserId
 * @returns {object} updated notification
 */
async function markNotificationRead(notificationId, adminUserId) {
  if (!notificationId) throw new AppError("Notification ID is required", 400);

  const { data: notification, error } = await supabase
    .from("notifications")
    .update({ is_read: true })
    .eq("id", notificationId)
    .eq("recipient_id", adminUserId)
    .select("id, recipient_id, payment_id, type, title, message, is_read, created_at")
    .maybeSingle();

  if (error) {
    logger.error("NotificationService.markNotificationRead", error);
    throw new AppError("Failed to mark notification as read", 500);
  }

  if (!notification) throw new AppError("Notification not found", 404);

  return notification;
}

module.exports = { getAdminNotifications, markNotificationRead };

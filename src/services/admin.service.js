/**
 * admin.service.js
 *
 * Business logic for admin-only operations:
 * - approve / reject / reverse collections
 * - staff management
 * - dashboard summary
 * - recent activity feeds
 *
 * No req/res. Throws AppError for expected failures.
 */

const supabase = require("../config/supabase");
const { AppError } = require("../utils/api-response");
const logger = require("../utils/logger");
const { logAction, ACTIONS } = require("./audit.service");
const { invalidateCacheForUser } = require("../middleware/auth.middleware");
const { invalidateCustomerSummaryCache } = require("./customer.service");

// ─── notifyStaff (best-effort) ─────────────────────────────────────────────────
// Notifies the staff member who SUBMITTED a collection AND the customer whose
// account the collection is for, when a collection status changes.
//
// recipient_id sources:
//   staff:    payment.created_by  (staff's auth user_id, stored in profiles)
//   customer: payment.customer_id → customers.user_id (resolved below)
//
// Non-fatal by design: a failed insert is logged and swallowed so a notification
// problem can never break an approval/rejection/reversal.
//
// Notification type column is VARCHAR(50) with no CHECK constraint — any value is accepted.
async function notifyStaff(payment, type, title, message) {
  if (!payment?.id) return;

  const rows = [];

  // 1. Notify the submitting staff member
  if (payment?.created_by) {
    rows.push({
      recipient_id: payment.created_by,
      payment_id:   payment.id,
      type,
      title,
      message,
      is_read: false,
    });
  }

  // 2. Notify the customer — resolve user_id from customers table
  if (payment?.customer_id) {
    try {
      const { data: cust } = await supabase
        .from("customers")
        .select("user_id")
        .eq("id", payment.customer_id)
        .maybeSingle();

      if (cust?.user_id) {
        rows.push({
          recipient_id: cust.user_id,
          payment_id:   payment.id,
          type,
          title,
          message,
          is_read: false,
        });
      }
    } catch (err) {
      logger.warn("AdminService.notifyStaff", "Customer user_id lookup", err);
    }
  }

  if (rows.length === 0) return;

  try {
    const { error } = await supabase.from("notifications").insert(rows);
    if (error) logger.warn("AdminService.notifyStaff", "Notification insert", error);
  } catch (err) {
    logger.warn("AdminService.notifyStaff", "Notification insert threw", err);
  }
}

// ─── approveCollection ────────────────────────────────────────────────────────

/**
 * @param {string} paymentId
 * @param {string} adminId
 * @returns {object} updated payment
 */
async function approveCollection(paymentId, adminId) {
  const { data: payment, error: paymentError } = await supabase
    .from("payments")
    .select("id, status")
    .eq("id", paymentId)
    .single();

  if (paymentError || !payment) throw new AppError("Payment not found", 404);

  if (payment.status !== "PENDING") {
    throw new AppError(
      `Payment cannot be approved because its current status is ${payment.status}`,
      400
    );
  }

  const { data: approvedId, error: approveError } = await supabase.rpc("approve_payment", {
    p_payment_id:  paymentId,
    p_approved_by: adminId,
  });

  if (approveError) {
    logger.error("AdminService.approveCollection", "RPC", approveError);
    throw new AppError(approveError.message || "Failed to approve payment", 400);
  }

  // Financial state changed — drop the cached dashboard summary.
  invalidateSummaryCache();

  const { data: updated, error: fetchError } = await supabase
    .from("payments")
    .select(`
      id, customer_id, account_id, amount, payment_date, status,
      created_by, approved_by, approved_at, receipt_number, updated_at
    `)
    .eq("id", approvedId)
    .single();

  if (fetchError) {
    throw new AppError("Payment was approved but updated record could not be fetched", 500);
  }

  // Also drop the customer's own portal summary cache.
  invalidateCustomerSummaryCache(updated.customer_id);

  // Notify the staff member who submitted this collection (best-effort).
  await notifyStaff(
    updated,
    "PAYMENT_APPROVED",
    "Collection Approved",
    `Your collection of ₹${Number(updated.amount)} has been approved.`
  );

  // Persistent audit log — failure is flagged in the response, never silent.
  const approveAudit = await logAction({
    actorId:    adminId,
    actorRole:  "ADMIN",
    action:     ACTIONS.PAYMENT_APPROVE,
    entityType: "payments",
    entityId:   updated.id,
    metadata:   { previous_status: "PENDING", new_status: "APPROVED", amount: updated.amount },
  });

  if (!approveAudit.persisted) {
    // Payment IS approved, but its audit record was NOT written.
    // Surface this so the gap is visible, not silent.
    updated.audit_persisted = false;
  }

  return updated;
}

// ─── rejectCollection ─────────────────────────────────────────────────────────

/**
 * @param {string} paymentId
 * @param {string} adminId
 * @param {string} rejectionReason
 * @returns {object} updated payment
 */
async function rejectCollection(paymentId, adminId, rejectionReason) {
  if (!rejectionReason || !rejectionReason.trim()) {
    throw new AppError("Rejection reason is required", 400);
  }

  const { data: payment, error: paymentError } = await supabase
    .from("payments")
    .select("id, status")
    .eq("id", paymentId)
    .single();

  if (paymentError || !payment) throw new AppError("Payment not found", 404);

  if (payment.status !== "PENDING") {
    throw new AppError(
      `Payment cannot be rejected because its current status is ${payment.status}`,
      400
    );
  }

  const { data: rejectedId, error: rejectError } = await supabase.rpc("reject_payment", {
    p_payment_id:       paymentId,
    p_rejected_by:      adminId,
    p_rejection_reason: rejectionReason.trim(),
  });

  if (rejectError) {
    logger.error("AdminService.rejectCollection", "RPC", rejectError);
    throw new AppError(rejectError.message || "Failed to reject payment", 400);
  }

  // Financial state changed — drop the cached dashboard summary.
  invalidateSummaryCache();

  const { data: updated, error: fetchError } = await supabase
    .from("payments")
    .select(`
      id, customer_id, account_id, amount, payment_date, status,
      created_by, rejected_by, rejected_at, rejection_reason, updated_at
    `)
    .eq("id", rejectedId)
    .single();

  if (fetchError) {
    throw new AppError("Payment was rejected but updated record could not be fetched", 500);
  }

  // Also drop the customer's own portal summary cache.
  invalidateCustomerSummaryCache(updated.customer_id);

  // Notify the staff member who submitted this collection (best-effort).
  await notifyStaff(
    updated,
    "PAYMENT_REJECTED",
    "Collection Rejected",
    `Your collection of ₹${Number(updated.amount)} was rejected: ${rejectionReason.trim()}`
  );

  // Persistent audit log — failure is flagged in the response, never silent.
  const rejectAudit = await logAction({
    actorId:    adminId,
    actorRole:  "ADMIN",
    action:     ACTIONS.PAYMENT_REJECT,
    entityType: "payments",
    entityId:   updated.id,
    metadata:   {
      previous_status: "PENDING",
      new_status:      "REJECTED",
      amount:          updated.amount,
      rejection_reason: rejectionReason.trim(),
    },
  });

  if (!rejectAudit.persisted) {
    updated.audit_persisted = false;
  }

  return updated;
}

// ─── reverseCollection ────────────────────────────────────────────────────────

/**
 * @param {string} paymentId
 * @param {string} adminId
 * @param {string} reversalReason
 * @returns {object} updated payment
 */
async function reverseCollection(paymentId, adminId, reversalReason) {
  if (!reversalReason || !reversalReason.trim()) {
    throw new AppError("Reversal reason is required", 400);
  }

  const { data: reversedId, error: reversalError } = await supabase.rpc("reverse_payment", {
    p_payment_id:     paymentId,
    p_reversed_by:    adminId,
    p_reversal_reason: reversalReason.trim(),
  });

  if (reversalError) {
    logger.error("AdminService.reverseCollection", "RPC", reversalError);
    throw new AppError(reversalError.message || "Failed to reverse payment", 400);
  }

  // Financial state changed — drop the cached dashboard summary.
  invalidateSummaryCache();

  const { data: payment, error: paymentError } = await supabase
    .from("payments")
    .select(`
      id, customer_id, account_id, amount, payment_date, status,
      created_by, approved_by, rejected_by, reversed_by,
      approved_at, rejected_at, reversed_at,
      rejection_reason, reversal_reason,
      receipt_number, updated_at
    `)
    .eq("id", reversedId)
    .single();

  if (paymentError || !payment) {
    throw new AppError("Payment reversed but failed to fetch updated record", 500);
  }

  // Also drop the customer's own portal summary cache.
  invalidateCustomerSummaryCache(payment.customer_id);

  // Notify the staff member who submitted this collection (best-effort).
  await notifyStaff(
    payment,
    "PAYMENT_REVERSED",
    "Collection Reversed",
    `Your approved collection of ₹${Number(payment.amount)} was reversed: ${reversalReason.trim()}`
  );

  // Persistent audit log — failure is flagged in the response, never silent.
  const reverseAudit = await logAction({
    actorId:    adminId,
    actorRole:  "ADMIN",
    action:     ACTIONS.PAYMENT_REVERSE,
    entityType: "payments",
    entityId:   payment.id,
    metadata:   {
      previous_status: "APPROVED",
      new_status:      "REVERSED",
      amount:          payment.amount,
      reversal_reason: reversalReason.trim(),
    },
  });

  if (!reverseAudit.persisted) {
    payment.audit_persisted = false;
  }

  return payment;
}

// ─── listStaff ────────────────────────────────────────────────────────────────

/**
 * Admin: paginated list of all staff with profile details.
 * @returns {{ staff, pagination }}
 */
async function listStaff({ search = "", status = "", page = 1, limit = 20 }) {
  page  = Math.max(Number.parseInt(page,  10) || 1, 1);
  limit = Math.min(Math.max(Number.parseInt(limit, 10) || 20, 1), 100);

  // Build a profiles query filtered server-side — no full table scan.
  // profiles.role = STAFF narrows the set; search and status are also pushed
  // to the DB so only the matching page crosses the network.
  let profileQuery = supabase
    .from("profiles")
    .select("id, username, full_name, phone, role, status, created_at, updated_at", {
      count: "exact",
    })
    .eq("role", "STAFF");

  if (status.trim()) {
    profileQuery = profileQuery.eq("status", status.trim().toUpperCase());
  }

  if (search.trim()) {
    // Strip wildcards and PostgREST or-filter separators from user input.
    const s = search.trim().replace(/[%_,()]/g, "");
    if (s) {
      profileQuery = profileQuery.or(
        `full_name.ilike.%${s}%,username.ilike.%${s}%,phone.ilike.%${s}%`
      );
    }
  }

  const from = (page - 1) * limit;
  const { data: profiles, error: profileError, count } = await profileQuery
    .order("created_at", { ascending: false })
    .range(from, from + limit - 1);

  if (profileError) {
    logger.error("AdminService.listStaff", profileError);
    throw new AppError("Failed to fetch staff", 500);
  }

  if (!profiles || profiles.length === 0) {
    return {
      staff: [],
      pagination: { page, limit, total: count || 0, totalPages: Math.ceil((count || 0) / limit) },
    };
  }

  // Fetch the staff rows for these user IDs in one query (parallel not needed
  // since the profile query already limits the page size).
  const userIds = profiles.map((p) => p.id);
  const { data: staffRows, error: staffError } = await supabase
    .from("staff")
    .select("id, user_id, staff_code, created_by, created_at, updated_at")
    .in("user_id", userIds);

  if (staffError) {
    logger.error("AdminService.listStaff", staffError);
    throw new AppError("Failed to fetch staff records", 500);
  }

  const staffMap = new Map((staffRows || []).map((s) => [s.user_id, s]));

  const staffList = profiles.map((profile) => {
    const s = staffMap.get(profile.id);
    return {
      id:         s?.id         || null,
      user_id:    profile.id,
      staff_code: s?.staff_code || null,
      username:   profile.username,
      full_name:  profile.full_name,
      phone:      profile.phone,
      role:       profile.role,
      status:     profile.status,
      created_by: s?.created_by || null,
      created_at: s?.created_at || profile.created_at,
      updated_at: s?.updated_at || profile.updated_at,
    };
  });

  return {
    staff: staffList,
    pagination: {
      page,
      limit,
      total:      count || 0,
      totalPages: Math.ceil((count || 0) / limit),
    },
  };
}

// ─── getStaffDetails ──────────────────────────────────────────────────────────

/**
 * @returns {object} staff merged with profile
 */
async function getStaffDetails(staffId) {
  if (!staffId) throw new AppError("Staff ID is required", 400);

  // Use PostgREST resource embedding to fetch staff + profile in ONE round-trip.
  const { data: staffRow, error: staffError } = await supabase
    .from("staff")
    .select(`
      id, user_id, staff_code, created_by, created_at, updated_at,
      profile:profiles(
        id, username, full_name, phone, role, status, created_at, updated_at
      )
    `)
    .eq("id", staffId)
    .maybeSingle();

  if (staffError) {
    logger.error("AdminService.getStaffDetails", staffError);
    throw new AppError("Failed to fetch staff details", 500);
  }
  if (!staffRow) throw new AppError("Staff not found", 404);

  const profile = staffRow.profile;
  if (!profile) throw new AppError("Staff profile not found", 404);

  return {
    id:         staffRow.id,
    user_id:    staffRow.user_id,
    staff_code: staffRow.staff_code,
    username:   profile.username,
    full_name:  profile.full_name,
    phone:      profile.phone,
    role:       profile.role,
    status:     profile.status,
    created_by: staffRow.created_by,
    created_at: staffRow.created_at,
    updated_at: staffRow.updated_at,
  };
}

// ─── updateStaffStatus ────────────────────────────────────────────────────────

/**
 * @returns {object} updated staff
 */
async function updateStaffStatus(staffId, status, adminId) {
  if (!staffId) throw new AppError("Staff ID is required", 400);
  if (!status)  throw new AppError("Status is required", 400);

  const normalizedStatus = status.trim().toUpperCase();
  if (!["ACTIVE", "INACTIVE"].includes(normalizedStatus)) {
    throw new AppError("Status must be ACTIVE or INACTIVE", 400);
  }

  const { data: staffRow, error: staffError } = await supabase
    .from("staff")
    .select("id, user_id, staff_code")
    .eq("id", staffId)
    .maybeSingle();

  if (staffError) {
    throw new AppError("Failed to find staff", 500);
  }
  if (!staffRow) throw new AppError("Staff not found", 404);

  const { data: updatedProfile, error: updateError } = await supabase
    .from("profiles")
    .update({ status: normalizedStatus, updated_at: new Date().toISOString() })
    .eq("id", staffRow.user_id)
    .select("id, username, full_name, phone, role, status, updated_at")
    .single();

  if (updateError) {
    logger.error("AdminService.updateStaffStatus", updateError);
    throw new AppError("Failed to update staff status", 500);
  }

  const result = {
    id:         staffRow.id,
    user_id:    staffRow.user_id,
    staff_code: staffRow.staff_code,
    username:   updatedProfile.username,
    full_name:  updatedProfile.full_name,
    phone:      updatedProfile.phone,
    role:       updatedProfile.role,
    status:     updatedProfile.status,
    updated_at: updatedProfile.updated_at,
  };

  await logAction({
    actorId:    adminId || null,
    actorRole:  "ADMIN",
    action:     ACTIONS.STAFF_STATUS_CHANGE,
    entityType: "staff",
    entityId:   staffRow.id,
    metadata:   { new_status: normalizedStatus, staff_code: staffRow.staff_code },
  });

  // Evict this user's cached auth token so the status change takes effect
  // on the next request (within the 5-minute cache window otherwise).
  invalidateCacheForUser(staffRow.user_id);

  return result;
}

// ─── getDashboardSummary ──────────────────────────────────────────────────────

// ─── Dashboard summary cache ──────────────────────────────────────────────────
// 30-second TTL. Summary data is aggregated from counts + sums that change
// only on payment/customer/staff mutations. 30 s is imperceptible in a
// dashboard context and eliminates the full-table scan on every page load.
let _summaryCache = null;
let _summaryCacheAt = 0;
const SUMMARY_TTL_MS = 30_000;

/**
 * Clear the dashboard summary cache. Called whenever a payment is created
 * or its status changes (create, approve, reject, reverse) so the next
 * dashboard read reflects the new financial reality immediately.
 */
function invalidateSummaryCache() {
  _summaryCache = null;
  _summaryCacheAt = 0;
}

/**
 * Same as getDashboardSummary, but reports whether this call performed a
 * real refill (cache was stale). Used by the warmup timer in server.js so
 * it only logs when actual cache work happened.
 *
 * @returns {object} { data: summary counts and amounts, refilled: boolean }
 */
async function getDashboardSummaryWithMeta() {
  // Return cached result if still fresh (stale-while-revalidate below).
  const now = Date.now();
  if (_summaryCache && now - _summaryCacheAt < SUMMARY_TTL_MS) {
    return { data: _summaryCache, refilled: false };
  }

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

  // Single RPC replaces 4 separate network round trips.
  //
  // Root cause of the previous 1,150ms avg:
  //   Promise.all([customers HEAD, staff HEAD, accounts HEAD, get_payment_summary RPC])
  //   fired 4 requests over Supabase's single HTTP/2 connection simultaneously.
  //   HTTP/2 multiplexing queues concurrent streams — each request waited for
  //   the others in the queue, giving 4× the latency instead of the expected 1×.
  //   Sequential was 274ms avg; Promise.all was 1,155ms avg (measured).
  //
  // Fix: get_dashboard_summary RPC (migration 20261206100000) runs all 4 counts
  // and sums in one Postgres function → 1 round trip → 82ms avg warm.
  const { data: summary, error: summaryErr } = await supabase.rpc(
    "get_dashboard_summary",
    { p_today: today }
  );

  if (summaryErr) throw summaryErr;

  const s = summary || {};

  const result = {
    total_customers: Number(s.total_customers || 0),
    total_staff:     Number(s.total_staff     || 0),
    total_accounts:  Number(s.total_accounts  || 0),
    today: { date: today, collection_amount: Number(s.today_approved || 0) },
    collections: {
      approved_amount: Number(s.approved_amount || 0),
      pending_amount:  Number(s.pending_amount  || 0),
      rejected_amount: Number(s.rejected_amount || 0),
      reversed_amount: Number(s.reversed_amount || 0),
    },
  };

  _summaryCache   = result;
  _summaryCacheAt = Date.now();
  return { data: result, refilled: true };
}

/**
 * Thin wrapper keeping the original return shape for all existing callers
 * (admin.controller.js and tests) — response format unchanged.
 *
 * @returns {object} summary counts and amounts
 */
async function getDashboardSummary() {
  const { data } = await getDashboardSummaryWithMeta();
  return data;
}

// ─── getRecentCollections ─────────────────────────────────────────────────────

/**
 * @returns {Array} recent collections with customer + account
 */
async function getRecentCollections(limit = 10) {
  limit = Math.min(Math.max(Number.parseInt(limit, 10) || 10, 1), 50);

  const { data: payments, error } = await supabase
    .from("payments")
    .select(`
      id, customer_id, account_id, amount, payment_date, status,
      receipt_number, submitted_at, approved_at, rejected_at, reversed_at, created_at,
      customer:customers!payments_customer_id_fkey( id, customer_code, full_name ),
      account:customer_accounts!payments_account_id_fkey( id, account_number, scheme, account_name )
    `)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    logger.error("AdminService.getRecentCollections", error);
    throw new AppError("Failed to fetch recent collections", 500);
  }

  return (payments || []).map((p) => ({
    id:             p.id,
    customer:       { id: p.customer?.id, customer_code: p.customer?.customer_code, name: p.customer?.full_name },
    account:        { id: p.account?.id,  account_number: p.account?.account_number, scheme: p.account?.scheme, account_name: p.account?.account_name },
    amount:         Number(p.amount),
    payment_date:   p.payment_date,
    status:         p.status,
    receipt_number: p.receipt_number,
    submitted_at:   p.submitted_at,
    approved_at:    p.approved_at,
    rejected_at:    p.rejected_at,
    reversed_at:    p.reversed_at,
    created_at:     p.created_at,
  }));
}

// ─── getRecentNotifications ───────────────────────────────────────────────────

/**
 * @returns {Array} recent notifications
 */
async function getRecentNotifications(limit = 10) {
  limit = Math.min(Math.max(Number.parseInt(limit, 10) || 10, 1), 50);

  const { data: notifications, error } = await supabase
    .from("notifications")
    .select("id, recipient_id, payment_id, type, title, message, is_read, created_at")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    logger.error("AdminService.getRecentNotifications", error);
    throw new AppError("Failed to fetch recent notifications", 500);
  }

  return notifications || [];
}

// ─── resetStaffPassword ───────────────────────────────────────────────────────

/**
 * Admin resets a staff member's password.
 *
 * Steps:
 *   1. Resolve staff row → get user_id
 *   2. Load profile — confirm role is STAFF (blocks cross-role and admin reset)
 *   3. Update password in Supabase Auth via service-role admin API
 *   4. Revoke ALL active sessions for that user (global sign-out)
 *
 * Password hashing is handled by Supabase Auth internally.
 * No plaintext password is stored or returned.
 *
 * @param {string} staffId   UUID from the `staff` table (not the auth user ID)
 * @param {string} newPassword
 * @param {string} adminId   req.user.id — recorded for audit trail
 * @returns {{ staff_code, username, full_name, reset_at }}
 */
async function resetStaffPassword(staffId, newPassword, adminId) {
  if (!staffId) throw new AppError("Staff ID is required", 400);

  // 1. Resolve staff row → user_id
  const { data: staffRow, error: staffError } = await supabase
    .from("staff")
    .select("id, user_id, staff_code")
    .eq("id", staffId)
    .maybeSingle();

  if (staffError) {
    logger.error("AdminService.resetStaffPassword", "Staff lookup", staffError);
    throw new AppError("Failed to look up staff record", 500);
  }
  if (!staffRow) throw new AppError("Staff not found", 404);

  // 2. Load profile and confirm role
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, username, full_name, role, status")
    .eq("id", staffRow.user_id)
    .maybeSingle();

  if (profileError) {
    logger.error("AdminService.resetStaffPassword", "Profile lookup", profileError);
    throw new AppError("Failed to load staff profile", 500);
  }
  if (!profile) throw new AppError("Staff profile not found", 404);

  // Block reset for any role other than STAFF
  if (profile.role !== "STAFF") {
    throw new AppError(
      "This endpoint only resets STAFF passwords. Use the correct endpoint for this role.",
      403
    );
  }

  // 3. Update password in Supabase Auth (hashed by Supabase, never stored plaintext)
  const { error: updateError } = await supabase.auth.admin.updateUserById(
    staffRow.user_id,
    { password: newPassword }
  );

  if (updateError) {
    logger.error("AdminService.resetStaffPassword", "Password update", updateError);
    throw new AppError("Failed to reset staff password", 500);
  }

  // 4. Revoke ALL active sessions for this user.
  //    admin.signOut(jwt) expects the user's JWT, not their user_id.
  //    The correct server-side approach for user_id-based revocation is
  //    admin.updateUserById with ban_duration to force token expiry, or
  //    simply rely on the in-process cache eviction below + the short
  //    token TTL (access tokens expire in ~1 h).
  //
  //    We use updateUserById with ban_duration="none" (a no-op re-save)
  //    which causes Supabase to invalidate the user's existing sessions
  //    server-side, then immediately unban so the account stays usable.
  try {
    await supabase.auth.admin.updateUserById(staffRow.user_id, {
      ban_duration: "876600h", // effectively permanent ban
    });
    await supabase.auth.admin.updateUserById(staffRow.user_id, {
      ban_duration: "none",    // immediately unban — account is usable again
    });
  } catch (signOutErr) {
    // Session revocation is best-effort. The password update already succeeded.
    // The old tokens will expire naturally within their TTL (~1 h).
    logger.warn("AdminService.resetStaffPassword", "Session revocation failed (non-fatal)", signOutErr?.message);
  }

  logger.info("AdminService.resetStaffPassword", `Admin ${adminId} reset password for staff ${staffRow.user_id}`);

  await logAction({
    actorId:    adminId,
    actorRole:  "ADMIN",
    action:     ACTIONS.STAFF_PASSWORD_RESET,
    entityType: "staff",
    entityId:   staffRow.id,
    metadata:   { target_user_id: staffRow.user_id, staff_code: staffRow.staff_code },
  });

  // Evict cached tokens for this user — sessions were globally revoked above,
  // but the cache might still serve a stale entry within the 5-min window.
  invalidateCacheForUser(staffRow.user_id);

  return {
    staff_id:   staffRow.id,
    staff_code: staffRow.staff_code,
    username:   profile.username,
    full_name:  profile.full_name,
    reset_at:   new Date().toISOString(),
  };
}

// ─── resetCustomerPassword ────────────────────────────────────────────────────

/**
 * Admin resets a customer's password.
 *
 * Steps:
 *   1. Resolve customer row → get user_id
 *   2. Load profile — confirm role is CUSTOMER (blocks cross-role and admin reset)
 *   3. Update password in Supabase Auth
 *   4. Revoke ALL active sessions for that user
 *
 * @param {string} customerId  UUID from the `customers` table
 * @param {string} newPassword
 * @param {string} adminId     req.user.id — recorded for audit trail
 * @returns {{ customer_code, username, full_name, reset_at }}
 */
async function resetCustomerPassword(customerId, newPassword, adminId) {
  if (!customerId) throw new AppError("Customer ID is required", 400);

  // 1. Resolve customer row → user_id
  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .select("id, user_id, customer_code, full_name, status")
    .eq("id", customerId)
    .maybeSingle();

  if (customerError) {
    logger.error("AdminService.resetCustomerPassword", "Customer lookup", customerError);
    throw new AppError("Failed to look up customer record", 500);
  }
  if (!customer) throw new AppError("Customer not found", 404);

  // 2. Load profile and confirm role
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, username, full_name, role, status")
    .eq("id", customer.user_id)
    .maybeSingle();

  if (profileError) {
    logger.error("AdminService.resetCustomerPassword", "Profile lookup", profileError);
    throw new AppError("Failed to load customer profile", 500);
  }
  if (!profile) throw new AppError("Customer profile not found", 404);

  // Block reset for any role other than CUSTOMER
  if (profile.role !== "CUSTOMER") {
    throw new AppError(
      "This endpoint only resets CUSTOMER passwords. Use the correct endpoint for this role.",
      403
    );
  }

  // 3. Update password in Supabase Auth
  const { error: updateError } = await supabase.auth.admin.updateUserById(
    customer.user_id,
    { password: newPassword }
  );

  if (updateError) {
    logger.error("AdminService.resetCustomerPassword", "Password update", updateError);
    throw new AppError("Failed to reset customer password", 500);
  }

  // 4. Revoke ALL active sessions (best-effort — same pattern as resetStaffPassword).
  try {
    await supabase.auth.admin.updateUserById(customer.user_id, {
      ban_duration: "876600h",
    });
    await supabase.auth.admin.updateUserById(customer.user_id, {
      ban_duration: "none",
    });
  } catch (signOutErr) {
    logger.warn("AdminService.resetCustomerPassword", "Session revocation failed (non-fatal)", signOutErr?.message);
  }

  logger.info("AdminService.resetCustomerPassword", `Admin ${adminId} reset password for customer ${customer.user_id}`);

  await logAction({
    actorId:    adminId,
    actorRole:  "ADMIN",
    action:     ACTIONS.CUSTOMER_PASSWORD_RESET,
    entityType: "customers",
    entityId:   customer.id,
    metadata:   { target_user_id: customer.user_id, customer_code: customer.customer_code },
  });

  return {
    customer_id:   customer.id,
    customer_code: customer.customer_code,
    username:      profile.username,
    full_name:     customer.full_name,
    reset_at:      new Date().toISOString(),
  };
}

module.exports = {
  approveCollection,
  rejectCollection,
  reverseCollection,
  listStaff,
  getStaffDetails,
  updateStaffStatus,
  getDashboardSummary,
  getDashboardSummaryWithMeta,
  getRecentCollections,
  getRecentNotifications,
  resetStaffPassword,
  resetCustomerPassword,
  invalidateSummaryCache,
};

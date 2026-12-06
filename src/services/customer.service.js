/**
 * customer.service.js
 *
 * All business logic for the customer domain.
 * Controllers call these functions and pass the results to AppSuccess.
 * This file never touches req or res.
 */

const supabase = require("../config/supabase");
const { AppError } = require("../utils/api-response");
const logger = require("../utils/logger");
const { logAction, ACTIONS } = require("./audit.service");

// ─── helpers ─────────────────────────────────────────────────────────────────

function maskAadhaar(raw) {
  const digits = (raw || "").replace(/\D/g, "");
  return digits.length === 12 ? `XXXX XXXX ${digits.slice(-4)}` : null;
}

function maskPan(raw) {
  const pan = (raw || "").trim().toUpperCase();
  return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)
    ? `XXXXX${pan.slice(5)}`
    : null;
}

// ─── createCustomer ───────────────────────────────────────────────────────────

/**
 * Create a new customer:
 *   1. Check username uniqueness
 *   2. Create Supabase Auth user
 *   3. Insert profile row
 *   4. Insert customer row
 *   Rolls back on any failure.
 *
 * @param {object} fields
 * @param {string} adminId - req.user.id of the creating admin
 * @returns {{ customer, profile, login }}
 */
async function createCustomer(fields, adminId) {
  const {
    full_name,
    phone,
    alternate_phone,
    aadhaar_number,
    pan_number,
    nominee_name,
    username,
    password,
  } = fields;

  const cleanFullName  = full_name.trim();
  const cleanPhone     = phone.trim();
  const cleanUsername  = username.trim().toLowerCase();
  const authEmail      = `${cleanUsername}@hisaabsaathi.local`;

  // Validate password length
  if (password.length < 6) {
    throw new AppError("Password must be at least 6 characters", 400);
  }

  // Create Supabase Auth user — this is a remote Auth API call (~700 ms, unavoidable).
  // Username uniqueness is enforced by the UNIQUE constraint on profiles.username.
  // We no longer do a pre-flight SELECT to check uniqueness — that was an extra
  // ~300 ms round-trip. The profile insert catches 23505 (unique violation) instead.
  const { data: authData, error: authError } = await supabase.auth.admin.createUser({
    email: authEmail,
    password,
    email_confirm: true,
  });

  if (authError || !authData?.user) {
    // A duplicate username generates a duplicate @hisaabsaathi.local email,
    // which Supabase Auth rejects here. Map that back to the original
    // "Username already exists" 409 (verified against profiles) instead of a 500.
    const { data: dupe } = await supabase
      .from("profiles")
      .select("id, username")
      .eq("username", cleanUsername)
      .maybeSingle();
    if (dupe) throw new AppError("Username already exists", 409);

    logger.error("CustomerService.createCustomer", "Auth user creation", authError);
    throw new AppError("Failed to create customer login account", 500);
  }

  const authUser = authData.user;

  // 4. Insert profile
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .insert({
      id:        authUser.id,
      username:  cleanUsername,
      full_name: cleanFullName,
      phone:     cleanPhone,
      role:      "CUSTOMER",
      status:    "ACTIVE",
    })
    .select("id, username, full_name, phone, role, status")
    .single();

  if (profileError) {
    logger.error("CustomerService.createCustomer", "Profile insert", profileError);
    await supabase.auth.admin.deleteUser(authUser.id);
    // 23505 = unique_violation — username already taken
    if (profileError.code === "23505") throw new AppError("Username already exists", 409);
    throw new AppError("Failed to create customer profile", 500);
  }

  // 5. Insert customer record
  const customerCode = `CUS-${Date.now()}`;

  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .insert({
      user_id:         authUser.id,
      customer_code:   customerCode,
      full_name:       cleanFullName,
      phone:           cleanPhone,
      alternate_phone: alternate_phone?.trim() || null,
      aadhaar_number:  aadhaar_number?.trim() || null,
      pan_number:      pan_number?.trim().toUpperCase() || null,
      nominee_name:    nominee_name?.trim() || null,
      status:          "ACTIVE",
      created_by:      adminId,
    })
    .select(`
      id, user_id, customer_code, full_name, phone, alternate_phone,
      aadhaar_number, pan_number, nominee_name, status,
      created_by, created_at, updated_at
    `)
    .single();

  if (customerError) {
    logger.error("CustomerService.createCustomer", "Customer insert", customerError);
    // Rollback profile then auth user
    await supabase.from("profiles").delete().eq("id", authUser.id);
    await supabase.auth.admin.deleteUser(authUser.id);
    throw new AppError("Failed to create customer", 500);
  }

  // Persistent audit log — fire-and-forget so it does not block the response.
  // logAction is non-throwing by design; failures are logged at ERROR level.
  // createCustomer does not use the persisted flag, so awaiting it was pure latency.
  logAction({
    actorId:    adminId,
    actorRole:  "ADMIN",
    action:     ACTIONS.CUSTOMER_CREATE,
    entityType: "customers",
    entityId:   customer.id,
    metadata:   {
      customer_code: customer.customer_code,
      username:      cleanUsername,
      phone:         cleanPhone,
    },
  }).catch((err) => logger.error("CustomerService.createCustomer", "Audit fire-and-forget failed", err));

  // A new customer changes total_customers in the dashboard summary — drop the cache
  // so the next dashboard read reflects the correct count immediately.
  // NOTE: admin.service requires this module, so a top-level destructure of
  // invalidateSummaryCache resolves to undefined inside the circular require.
  // Lazy require at call time — by then admin.service is fully loaded.
  require("./admin.service").invalidateSummaryCache();

  return {
    customer,
    profile,
    login: { username: cleanUsername, email: authEmail },
  };
}

// ─── listCustomers ────────────────────────────────────────────────────────────

/**
 * @param {{ search, status, page, limit }} filters
 * @returns {{ customers, pagination }}
 */
async function listCustomers({ search = "", status, page = 1, limit = 20 }) {
  page  = Math.max(parseInt(page,  10) || 1, 1);
  limit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);

  const from = (page - 1) * limit;
  const to   = from + limit - 1;

  let query = supabase
    .from("customers")
    .select("id, customer_code, full_name, phone, alternate_phone, status, created_at", {
      count: "exact",
    });

  if (search && search.trim()) {
    const s = search.trim().replace(/[%_]/g, "");
    query = query.or(
      `full_name.ilike.%${s}%,phone.ilike.%${s}%,customer_code.ilike.%${s}%`
    );
  }

  if (status && status.trim()) {
    query = query.eq("status", status.trim().toUpperCase());
  }

  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .range(from, to);

  if (error) {
    logger.error("CustomerService.listCustomers", error);
    throw new AppError("Failed to fetch customers", 500);
  }

  const total      = count || 0;
  const totalPages = Math.ceil(total / limit);

  return {
    customers: data || [],
    pagination: { page, limit, total, totalPages },
  };
}

// ─── getCustomerById ──────────────────────────────────────────────────────────

/**
 * Fetch customer + their accounts by customer UUID.
 * @returns {{ customer, accounts }}
 */
async function getCustomerById(customerId) {
  // Run customer + accounts queries in parallel — they are independent.
  const [
    { data: customer, error: customerError },
    { data: accounts, error: accountsError },
  ] = await Promise.all([
    supabase
      .from("customers")
      .select(`
        id, user_id, customer_code, full_name, phone, alternate_phone,
        aadhaar_number, pan_number, nominee_name, status,
        created_by, created_at, updated_at
      `)
      .eq("id", customerId)
      .single(),
    supabase
      .from("customer_accounts")
      .select(`
        id, customer_id, account_number, scheme, account_name,
        collection_amount, frequency, start_date, maturity_date,
        previous_paid, status, created_at, updated_at
      `)
      .eq("customer_id", customerId)
      .order("created_at", { ascending: true }),
  ]);

  if (customerError || !customer) {
    throw new AppError("Customer not found", 404);
  }

  if (accountsError) {
    logger.error("CustomerService.getCustomerById", "Accounts fetch", accountsError);
    throw new AppError("Failed to fetch customer accounts", 500);
  }

  return { customer, accounts: accounts || [] };
}

// ─── getMyProfile ─────────────────────────────────────────────────────────────

/**
 * Customer portal: get own profile with masked sensitive fields.
 * @param {string} userId - Supabase auth user ID from req.user.id
 * @returns {object} masked customer
 */
async function getMyProfile(userId) {
  const { data: customer, error } = await supabase
    .from("customers")
    .select(`
      id, user_id, customer_code, full_name, phone, alternate_phone,
      aadhaar_number, pan_number, nominee_name, status, created_at, updated_at
    `)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    logger.error("CustomerService.getMyProfile", error);
    throw new AppError("Failed to fetch customer profile", 500);
  }

  if (!customer) throw new AppError("Customer profile not found", 404);

  if (customer.status !== "ACTIVE") {
    throw new AppError("Customer account is inactive", 403);
  }

  return {
    id:              customer.id,
    user_id:         customer.user_id,
    customer_code:   customer.customer_code,
    full_name:       customer.full_name,
    phone:           customer.phone,
    alternate_phone: customer.alternate_phone,
    aadhaar:         maskAadhaar(customer.aadhaar_number),
    pan:             maskPan(customer.pan_number),
    nominee_name:    customer.nominee_name,
    status:          customer.status,
    created_at:      customer.created_at,
    updated_at:      customer.updated_at,
  };
}

// ─── getMyAccounts ────────────────────────────────────────────────────────────

/**
 * Customer portal: get own accounts.
 * @param {string} userId
 * @param {{ status?: string }} [opts]
 * @returns {{ customer, accounts }}
 */
async function getMyAccounts(userId, { status } = {}) {
  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .select("id, customer_code, full_name, status")
    .eq("user_id", userId)
    .maybeSingle();

  if (customerError) {
    logger.error("CustomerService.getMyAccounts", customerError);
    throw new AppError("Failed to fetch customer", 500);
  }

  if (!customer)              throw new AppError("Customer profile not found", 404);
  if (customer.status !== "ACTIVE") throw new AppError("Customer account is inactive", 403);

  let accountQuery = supabase
    .from("customer_accounts")
    .select(`
      id, customer_id, account_number, scheme, account_name,
      collection_amount, frequency, start_date, maturity_date,
      previous_paid, status, created_at, updated_at
    `)
    .eq("customer_id", customer.id)
    .order("created_at", { ascending: true });

  // Optional status filter (ACTIVE / INACTIVE) — validated by Joi before reaching here
  if (status) accountQuery = accountQuery.eq("status", status.toUpperCase());

  const { data: accounts, error: accountsError } = await accountQuery;

  if (accountsError) {
    logger.error("CustomerService.getMyAccounts", "Accounts", accountsError);
    throw new AppError("Failed to fetch customer accounts", 500);
  }

  return {
    customer: {
      id:            customer.id,
      customer_code: customer.customer_code,
      full_name:     customer.full_name,
    },
    accounts: accounts || [],
  };
}

// ─── getMyAccountDetails ──────────────────────────────────────────────────────

/**
 * Customer portal: single account with payment summary.
 * @returns {{ customer, account, summary }}
 */
async function getMyAccountDetails(userId, accountId) {
  // Resolve customer and account in parallel — ownership is verified
  // afterwards by comparing account.customer_id with customer.id.
  const [custRes, accRes] = await Promise.all([
    supabase
      .from("customers")
      .select("id, customer_code, full_name, phone, status")
      .eq("user_id", userId)
      .maybeSingle(),
    supabase
      .from("customer_accounts")
      .select(`
        id, customer_id, account_number, scheme, account_name,
        collection_amount, frequency, start_date, maturity_date,
        previous_paid, status, created_at, updated_at
      `)
      .eq("id", accountId)
      .maybeSingle(),
  ]);

  const { data: customer, error: customerError } = custRes;
  const { data: account,  error: accountError }  = accRes;

  if (customerError) {
    logger.error("CustomerService.getMyAccountDetails", customerError);
    throw new AppError("Failed to fetch customer", 500);
  }
  if (accountError) {
    logger.error("CustomerService.getMyAccountDetails", "Account", accountError);
    throw new AppError("Failed to fetch account", 500);
  }

  if (!customer) throw new AppError("Customer record not found", 404);
  if (!account || account.customer_id !== customer.id) throw new AppError("Account not found", 404);

  // One payments query for both approved and pending sums (split in Node)
  const { data: payments, error: paymentsError } = await supabase
    .from("payments")
    .select("amount, status")
    .eq("account_id", account.id)
    .eq("customer_id", customer.id)
    .in("status", ["APPROVED", "PENDING"]);

  if (paymentsError) {
    throw new AppError("Failed to calculate collection summary", 500);
  }

  let approvedCollection = 0;
  let pendingCollection  = 0;
  for (const p of payments || []) {
    if (p.status === "APPROVED") approvedCollection += Number(p.amount);
    else if (p.status === "PENDING") pendingCollection += Number(p.amount);
  }
  const previousPaid = Number(account.previous_paid || 0);

  return {
    customer: {
      id:            customer.id,
      customer_code: customer.customer_code,
      full_name:     customer.full_name,
      phone:         customer.phone,
      status:        customer.status,
    },
    account,
    summary: {
      previous_paid:       previousPaid,
      approved_collection: approvedCollection,
      pending_collection:  pendingCollection,
      total_collection:    previousPaid + approvedCollection,
    },
  };
}

// ─── getMyAccountPayments ─────────────────────────────────────────────────────

/**
 * Customer portal: payment history for one account.
 * @returns {{ account, payments }}
 */
async function getMyAccountPayments(userId, accountId) {
  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .select("id")
    .eq("user_id", userId)
    .maybeSingle();

  if (customerError) {
    throw new AppError("Failed to fetch customer", 500);
  }
  if (!customer) throw new AppError("Customer record not found", 404);

  const { data: account, error: accountError } = await supabase
    .from("customer_accounts")
    .select("id, account_number, scheme, account_name")
    .eq("id", accountId)
    .eq("customer_id", customer.id)
    .maybeSingle();

  if (accountError) {
    throw new AppError("Failed to fetch account", 500);
  }
  if (!account) throw new AppError("Account not found", 404);

  const { data: payments, error: paymentsError } = await supabase
    .from("payments")
    .select(`
      id, account_id, amount, payment_date, reference_number, status,
      receipt_number, notes, submitted_at, approved_at,
      rejected_at, reversed_at, rejection_reason, reversal_reason,
      created_at, updated_at
    `)
    .eq("account_id", account.id)
    .eq("customer_id", customer.id)
    .order("payment_date", { ascending: false });

  if (paymentsError) {
    throw new AppError("Failed to fetch payment history", 500);
  }

  return { account, payments: payments || [] };
}

// ─── getMyPaymentDetails ──────────────────────────────────────────────────────

/**
 * Customer portal: detail view of a single payment.
 * @returns {{ customer, account, payment }}
 */
async function getMyPaymentDetails(userId, paymentId) {
  // Customer and payment (with its account embedded server-side) fetched
  // in parallel; ownership verified afterwards via payment.customer_id.
  const [custRes, payRes] = await Promise.all([
    supabase
      .from("customers")
      .select("id, customer_code, full_name, phone")
      .eq("user_id", userId)
      .maybeSingle(),
    supabase
      .from("payments")
      .select(`
        id, customer_id, account_id, amount, payment_date, reference_number,
        status, submitted_at, approved_at, rejected_at, reversed_at,
        rejection_reason, reversal_reason, receipt_number,
        notes, created_at, updated_at,
        account:customer_accounts!payments_account_id_fkey(
          id, account_number, scheme, account_name, collection_amount, frequency
        )
      `)
      .eq("id", paymentId)
      .maybeSingle(),
  ]);

  const { data: customer, error: customerError } = custRes;
  const { data: payment, error: paymentError }  = payRes;

  if (customerError) {
    throw new AppError("Failed to fetch customer", 500);
  }
  if (!customer) throw new AppError("Customer record not found", 404);

  if (paymentError) {
    throw new AppError("Failed to fetch payment", 500);
  }
  // Ownership: a payment that doesn't exist OR belongs to someone else is 404.
  if (!payment || payment.customer_id !== customer.id) throw new AppError("Payment not found", 404);

  const { account, ...paymentFields } = payment;

  if (!account) throw new AppError("Account not found", 404);

  return { customer, account, payment: paymentFields };
}

// ─── getMyAccountPaymentsPaginated ────────────────────────────────────────────

/**
 * Customer portal: paginated payment history for one account.
 * Replaces the unbounded getMyAccountPayments; now accepts { status, page, limit }.
 * @returns {{ account, payments, pagination }}
 */
async function getMyAccountPaymentsPaginated(userId, accountId, { status, page = 1, limit = 20 }) {
  page  = Math.max(Number.parseInt(page,  10) || 1, 1);
  limit = Math.min(Math.max(Number.parseInt(limit, 10) || 20, 1), 100);

  // Customer + account in parallel; ownership verified after.
  const [custRes, accRes] = await Promise.all([
    supabase
      .from("customers")
      .select("id")
      .eq("user_id", userId)
      .maybeSingle(),
    supabase
      .from("customer_accounts")
      .select("id, customer_id, account_number, scheme, account_name")
      .eq("id", accountId)
      .maybeSingle(),
  ]);

  const { data: customer, error: customerError } = custRes;
  const { data: account,  error: accountError }  = accRes;

  if (customerError) throw new AppError("Failed to fetch customer", 500);
  if (!customer)      throw new AppError("Customer record not found", 404);
  if (accountError)   throw new AppError("Failed to fetch account", 500);
  if (!account || account.customer_id !== customer.id) throw new AppError("Account not found", 404);

  // Keep the returned account shape identical to before (no customer_id).
  const { customer_id: _owner, ...accountPublic } = account;

  const from = (page - 1) * limit;
  const to   = from + limit - 1;

  let query = supabase
    .from("payments")
    .select(`
      id, account_id, amount, payment_date, reference_number, status,
      receipt_number, notes, submitted_at, approved_at,
      rejected_at, reversed_at, rejection_reason, reversal_reason,
      created_at, updated_at
    `, { count: "exact" })
    .eq("account_id", account.id)
    .eq("customer_id", customer.id)
    .order("payment_date", { ascending: false });

  if (status) query = query.eq("status", status);

  const { data: payments, error: paymentsError, count } = await query.range(from, to);

  if (paymentsError) throw new AppError("Failed to fetch payment history", 500);

  return {
    account: accountPublic,
    payments:   payments || [],
    pagination: {
      page,
      limit,
      total:      count || 0,
      totalPages: Math.ceil((count || 0) / limit),
    },
  };
}

// ─── getMyDashboardSummary ────────────────────────────────────────────────────

/**
 * Customer portal: dashboard summary scoped to this customer's accounts.
 *
 * Financial rule: reversed collections leave the approved total and appear
 * in their own bucket — matches admin + staff dashboard logic.
 * "Today" is computed in IST (Asia/Kolkata). payment_date is a DATE column
 * stored as YYYY-MM-DD, so string comparison is exact and correct.
 *
 * @param {string} userId  req.user.id
 * @returns {object}
 */
async function getMyDashboardSummary(userId) {
  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .select("id, customer_code, full_name, status")
    .eq("user_id", userId)
    .maybeSingle();

  if (customerError) throw new AppError("Failed to fetch customer", 500);
  if (!customer)     throw new AppError("Customer record not found", 404);

  // Cache hit? (populated below, invalidated by payment mutations)
  const cached = _mySummaryCache.get(customer.id);
  if (cached && Date.now() - cached.at < MY_SUMMARY_TTL_MS) {
    return cached.data;
  }

  // Accounts and payments in parallel — both depend only on customer.id.
  const [accRes, payRes] = await Promise.all([
    supabase
      .from("customer_accounts")
      .select("id, status")
      .eq("customer_id", customer.id),
    supabase
      .from("payments")
      .select("id, amount, status, payment_date")
      .eq("customer_id", customer.id),
  ]);

  const { data: accounts, error: accountsError } = accRes;
  const { data: payments, error: paymentsError } = payRes;

  if (accountsError) throw new AppError("Failed to fetch accounts", 500);
  if (paymentsError) throw new AppError("Failed to fetch collection summary", 500);

  const allAccounts     = accounts || [];
  const totalAccounts   = allAccounts.length;
  const activeAccounts  = allAccounts.filter((a) => a.status === "ACTIVE").length;

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

  let pendingCount  = 0, pendingAmount  = 0;
  let approvedCount = 0, approvedAmount = 0;
  let rejectedCount = 0, rejectedAmount = 0;
  let reversedCount = 0, reversedAmount = 0;
  let todayApproved = 0;

  for (const p of payments || []) {
    const amt = Number(p.amount) || 0;
    switch (p.status) {
      case "PENDING":  pendingCount++;  pendingAmount  += amt; break;
      case "APPROVED": approvedCount++; approvedAmount += amt; if (p.payment_date === today) todayApproved += amt; break;
      case "REJECTED": rejectedCount++; rejectedAmount += amt; break;
      case "REVERSED": reversedCount++; reversedAmount += amt; break;
    }
  }

  const result = {
    customer: { id: customer.id, customer_code: customer.customer_code, full_name: customer.full_name },
    accounts: { total: totalAccounts, active: activeAccounts, inactive: totalAccounts - activeAccounts },
    today:    { date: today, approved_amount: todayApproved },
    collections: {
      pending:  { count: pendingCount,  amount: pendingAmount  },
      approved: { count: approvedCount, amount: approvedAmount },
      rejected: { count: rejectedCount, amount: rejectedAmount },
      reversed: { count: reversedCount, amount: reversedAmount },
    },
  };

  _mySummaryCache.set(customer.id, { data: result, at: Date.now() });
  return result;
}

// ─── Customer summary cache ───────────────────────────────────────────────────
// 15-second TTL, keyed by customer_id. Cleared by payment mutations
// (create, approve, reject, reverse) via invalidateCustomerSummaryCache
// so the customer's own dashboard never shows stale financial totals.
const _mySummaryCache = new Map();
const MY_SUMMARY_TTL_MS = 15_000;

/**
 * Drop the cached dashboard summary for one customer.
 * @param {string} customerId
 */
function invalidateCustomerSummaryCache(customerId) {
  if (customerId) _mySummaryCache.delete(customerId);
}

// ─── getMyNotifications ───────────────────────────────────────────────────────

/**
 * Customer portal: list own notifications.
 * recipient_id = userId — customer only sees their own.
 * @returns {{ notifications, pagination }}
 */
async function getMyNotifications(userId, { unread_only = false, page = 1, limit = 20 }) {
  page  = Math.max(Number.parseInt(page,  10) || 1, 1);
  limit = Math.min(Math.max(Number.parseInt(limit, 10) || 20, 1), 100);
  const from = (page - 1) * limit;
  const to   = from + limit - 1;

  let query = supabase
    .from("notifications")
    .select("id, recipient_id, payment_id, type, title, message, is_read, created_at", { count: "exact" })
    .eq("recipient_id", userId)
    .order("created_at", { ascending: false });

  if (unread_only === true || String(unread_only) === "true") {
    query = query.eq("is_read", false);
  }

  const { data: notifications, error, count } = await query.range(from, to);

  if (error) {
    logger.error("CustomerService.getMyNotifications", error);
    throw new AppError("Failed to fetch notifications", 500);
  }

  return {
    notifications: notifications || [],
    pagination: { page, limit, total: count || 0, totalPages: Math.ceil((count || 0) / limit) },
  };
}

// ─── markMyNotificationRead ───────────────────────────────────────────────────

/**
 * Customer portal: mark one notification read.
 * .eq("recipient_id", userId) enforces ownership.
 */
async function markMyNotificationRead(notificationId, userId) {
  const { data: notification, error } = await supabase
    .from("notifications")
    .update({ is_read: true })
    .eq("id", notificationId)
    .eq("recipient_id", userId)
    .select("id, recipient_id, payment_id, type, title, message, is_read, created_at")
    .maybeSingle();

  if (error) {
    logger.error("CustomerService.markMyNotificationRead", error);
    throw new AppError("Failed to mark notification as read", 500);
  }

  if (!notification) throw new AppError("Notification not found", 404);
  return notification;
}

module.exports = {
  createCustomer,
  listCustomers,
  getCustomerById,
  getMyProfile,
  getMyAccounts,
  getMyAccountDetails,
  getMyAccountPayments,
  getMyPaymentDetails,
  getMyAccountPaymentsPaginated,
  getMyDashboardSummary,
  getMyNotifications,
  markMyNotificationRead,
  invalidateCustomerSummaryCache,
};

/**
 * staff.service.js
 *
 * Business logic for staff management and all staff-facing operations.
 * No req/res. Throws AppError for expected failures.
 *
 * Changes vs original:
 *   - listStaffCollections: replaced N+1 per-payment loop with two
 *     batch queries (one for unique customerIds, one for unique accountIds)
 *   - getStaffCollectionDetails: added UUID format guard before DB call
 *   - submitStaffCollection: passes reference_number + notes to RPC
 *   - getStaffDashboardSummary: NEW — collection totals scoped to staffId
 */

const supabase = require("../config/supabase");
const { AppError } = require("../utils/api-response");
const logger = require("../utils/logger");
const { logAction, ACTIONS } = require("./audit.service");
const { invalidateSummaryCache } = require("./admin.service");
const { invalidateCustomerSummaryCache } = require("./customer.service");

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ─── createStaff ──────────────────────────────────────────────────────────────

/**
 * Admin creates a staff member (3-step: auth user → profile → staff row).
 * @param {object} fields  { full_name, username, phone?, password }
 * @param {string} adminId
 */
async function createStaff(fields, adminId) {
  const { full_name, username, phone, password } = fields;

  const cleanName     = full_name.trim();
  const cleanUsername = username.trim().toLowerCase();
  const cleanPhone    = phone ? phone.trim() : null;

  // Service-level guards (Joi already validated format, these catch edge cases)
  if (cleanUsername.length < 3) {
    throw new AppError("Username must be at least 3 characters", 400);
  }
  if (!/^[a-z0-9._-]+$/.test(cleanUsername)) {
    throw new AppError(
      "Username can contain only letters, numbers, dot, underscore and hyphen",
      400
    );
  }
  if (password.length < 6) {
    throw new AppError("Password must be at least 6 characters", 400);
  }

  // Check username uniqueness
  const { data: existingProfile, error: profileCheckError } = await supabase
    .from("profiles")
    .select("id")
    .eq("username", cleanUsername)
    .maybeSingle();

  if (profileCheckError) {
    logger.error("StaffService.createStaff", "Username check", profileCheckError);
    throw new AppError("Failed to check username", 500);
  }
  if (existingProfile) {
    throw new AppError("Username already exists", 409);
  }

  const authEmail = `${cleanUsername}@hisaabsaathi.local`;

  const { data: authData, error: authError } = await supabase.auth.admin.createUser({
    email:         authEmail,
    password,
    email_confirm: true,
  });

  if (authError) {
    logger.error("StaffService.createStaff", "Auth creation", authError);
    throw new AppError("Failed to create staff authentication", 500);
  }

  const userId    = authData.user.id;
  const staffCode = `STF-${Date.now()}`;

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .insert([{
      id:        userId,
      role:      "STAFF",
      username:  cleanUsername,
      full_name: cleanName,
      phone:     cleanPhone,
      status:    "ACTIVE",
    }])
    .select()
    .single();

  if (profileError) {
    logger.error("StaffService.createStaff", "Profile insert", profileError);
    await supabase.auth.admin.deleteUser(userId);
    throw new AppError("Failed to create staff profile", 500);
  }

  const { data: staff, error: staffError } = await supabase
    .from("staff")
    .insert([{
      user_id:    userId,
      staff_code: staffCode,
      created_by: adminId,
    }])
    .select()
    .single();

  if (staffError) {
    logger.error("StaffService.createStaff", "Staff insert", staffError);
    await supabase.from("profiles").delete().eq("id", userId);
    await supabase.auth.admin.deleteUser(userId);
    throw new AppError("Failed to create staff record", 500);
  }

  const staffResult = {
    id:         staff.id,
    user_id:    staff.user_id,
    staff_code: staff.staff_code,
    full_name:  profile.full_name,
    username:   profile.username,
    phone:      profile.phone,
    role:       profile.role,
    status:     profile.status,
  };

  await logAction({
    actorId:    adminId,
    actorRole:  "ADMIN",
    action:     ACTIONS.STAFF_CREATE,
    entityType: "staff",
    entityId:   staff.id,
    metadata:   { staff_code: staff.staff_code, username: profile.username },
  });

  // A new staff member changes total_staff in the dashboard summary — drop the cache.
  invalidateSummaryCache();

  return staffResult;
}

// ─── listStaffCustomers ───────────────────────────────────────────────────────

/**
 * Staff: paginated customer search (read-only, all customers visible).
 * @returns {{ customers, pagination }}
 */
async function listStaffCustomers({ search = "", page = 1, limit = 20 }) {
  page  = Math.max(parseInt(page,  10) || 1, 1);
  limit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);

  const from = (page - 1) * limit;
  const to   = from + limit - 1;

  let query = supabase
    .from("customers")
    .select(
      "id, customer_code, full_name, phone, alternate_phone, status, created_at",
      { count: "exact" }
    );

  if (search && search.trim()) {
    const s = search.trim().replace(/[%_]/g, "");
    query = query.or(
      `full_name.ilike.%${s}%,phone.ilike.%${s}%,customer_code.ilike.%${s}%`
    );
  }

  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .range(from, to);

  if (error) {
    logger.error("StaffService.listStaffCustomers", error);
    throw new AppError("Failed to fetch customers", 500);
  }

  return {
    customers:  data || [],
    pagination: { page, limit, total: count || 0, totalPages: Math.ceil((count || 0) / limit) },
  };
}

// ─── getStaffCustomerDetails ──────────────────────────────────────────────────

/**
 * Staff: view one customer plus their ACTIVE accounts.
 * Only ACTIVE customers are visible — prevents staff from collecting on
 * deactivated accounts.
 * @returns {{ customer, accounts }}
 */
async function getStaffCustomerDetails(customerId) {
  if (!UUID_RE.test(customerId)) {
    throw new AppError("Invalid customer ID — must be a UUID", 400);
  }

  // Customer and its active accounts in parallel — independent queries.
  const [custRes, accRes] = await Promise.all([
    supabase
      .from("customers")
      .select("id, customer_code, full_name, phone, alternate_phone, status, created_at")
      .eq("id", customerId)
      .single(),
    supabase
      .from("customer_accounts")
      .select(`
        id, customer_id, account_number, scheme, account_name,
        collection_amount, frequency, start_date, maturity_date, previous_paid, status
      `)
      .eq("customer_id", customerId)
      .eq("status", "ACTIVE")
      .order("created_at", { ascending: false }),
  ]);

  const { data: customer, error: customerError } = custRes;
  const { data: accounts, error: accountsError } = accRes;

  if (customerError) {
    if (customerError.code === "PGRST116") throw new AppError("Customer not found", 404);
    logger.error("StaffService.getStaffCustomerDetails", "Customer lookup", customerError);
    throw new AppError("Failed to fetch customer", 500);
  }

  if (customer.status !== "ACTIVE") {
    throw new AppError("Customer account is inactive", 400);
  }

  if (accountsError) {
    logger.error("StaffService.getStaffCustomerDetails", "Accounts", accountsError);
    throw new AppError("Failed to fetch customer accounts", 500);
  }

  return { customer, accounts: accounts || [] };
}

// ─── submitStaffCollection ────────────────────────────────────────────────────

/**
 * Staff submits a collection → status becomes PENDING.
 * Balance is NOT updated here; only Admin approval triggers that via RPC.
 *
 * Idempotency: caller must supply an `Idempotency-Key` header containing a
 * UUID. Duplicate requests with the same key return the original payment
 * without creating a second record. A key cannot be reused with a different
 * account/amount combination — the original record is returned as-is.
 *
 * @param {object} fields  { customer_id, account_id, amount, payment_date,
 *                           reference_number?, notes? }
 * @param {string} staffUserId     req.user.id (from authenticate middleware)
 * @param {string} idempotencyKey  req.headers['idempotency-key']
 * @returns {{ payment, notificationCreated, duplicate }}
 */
async function submitStaffCollection(fields, staffUserId, idempotencyKey) {
  const { customer_id, account_id, amount, payment_date, reference_number, notes } = fields;

  // Joi already validated these; double-check in service for defence-in-depth
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new AppError("Amount must be greater than 0", 400);
  }

  if (!payment_date || Number.isNaN(new Date(payment_date).getTime())) {
    throw new AppError("Invalid payment date", 400);
  }

  // Idempotency-Key must be present and a UUID before anything else runs.
  if (!idempotencyKey) {
    throw new AppError("Idempotency-Key header is required", 400);
  }
  if (!UUID_RE.test(idempotencyKey)) {
    throw new AppError("Idempotency-Key must be a valid UUID", 400);
  }

  // The four pre-flight checks are independent — run them in parallel and
  // verify in the original order so error precedence is unchanged.
  const [custRes, accRes, staffRes, idemRes] = await Promise.all([
    supabase
      .from("customers")
      .select("id, full_name, customer_code, status")
      .eq("id", customer_id)
      .single(),
    supabase
      .from("customer_accounts")
      .select("id, customer_id, account_number, scheme, account_name, collection_amount, frequency, status")
      .eq("id", account_id)
      .eq("customer_id", customer_id)   // ownership check — cannot collect on another customer's account
      .single(),
    supabase
      .from("profiles")
      .select("id, full_name, username")
      .eq("id", staffUserId)
      .eq("role", "STAFF")
      .eq("status", "ACTIVE")
      .single(),
    idempotencyKey && UUID_RE.test(idempotencyKey)
      ? supabase
          .from("payments")
          .select("*")
          .eq("idempotency_key", idempotencyKey)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  const { data: customer, error: customerError } = custRes;
  const { data: account, error: accountError } = accRes;
  const { data: staffProfile, error: staffProfileError } = staffRes;
  const { data: existingPayment, error: idempotencyError } = idemRes;

  if (customerError || !customer) throw new AppError("Customer not found", 404);
  if (customer.status !== "ACTIVE")  throw new AppError("Customer is inactive", 400);

  if (accountError || !account) throw new AppError("Account not found for this customer", 404);
  if (account.status !== "ACTIVE")   throw new AppError("Account is inactive", 400);

  // Confirm staff profile is active (extra guard: revoked staff cannot submit)
  if (staffProfileError || !staffProfile) {
    throw new AppError("Active staff profile not found", 403);
  }

  if (idempotencyError) {
    logger.error("StaffService.submitStaffCollection", "Idempotency check", idempotencyError);
    throw new AppError("Failed to verify payment request", 500);
  }

  if (existingPayment) {
    return {
      payment: {
        id:             existingPayment.id,
        customer_id:    existingPayment.customer_id,
        account_id:     existingPayment.account_id,
        amount:         existingPayment.amount,
        payment_date:   existingPayment.payment_date,
        status:         existingPayment.status,
        submitted_by:   existingPayment.created_by,
      },
      notificationCreated: false,
      duplicate: true,
    };
  }

  // Submit via Supabase RPC — creates PENDING payment atomically with reference_number + notes.
  // The RPC accepts p_reference_number and p_notes as DEFAULT NULL params,
  // so passing them here eliminates the previous two-step partial-failure window.
  const { data: paymentId, error: paymentError } = await supabase.rpc("submit_payment", {
    p_customer_id:      customer_id,
    p_account_id:       account_id,
    p_amount:           numericAmount,
    p_payment_date:     payment_date,
    p_created_by:       staffUserId,
    p_reference_number: reference_number ? reference_number.trim() : null,
    p_notes:            notes ? notes.trim() : null,
  });

  if (paymentError) {
    logger.error("StaffService.submitStaffCollection", "RPC", paymentError);
    throw new AppError(paymentError.message || "Failed to submit collection", 400);
  }

  // New PENDING payment affects the dashboard summary — drop the cache.
  invalidateSummaryCache();
  invalidateCustomerSummaryCache(customer_id);

  // Persist the idempotency key and fetch the admin notification list in
  // parallel — both are independent of each other.
  // On a true concurrent race, the second UPDATE will fail with a 23505 unique violation;
  // we catch that and return the first successfully-keyed row.
  const [keyUpdateRes, adminsRes] = await Promise.all([
    supabase
      .from("payments")
      .update({ idempotency_key: idempotencyKey })
      .eq("id", paymentId)
      .is("idempotency_key", null), // only update if not yet set (idempotent update)
    supabase
      .from("profiles")
      .select("id")
      .eq("role", "ADMIN")
      .eq("status", "ACTIVE"),
  ]);

  const { error: keyError } = keyUpdateRes;
  const { data: admins, error: adminsError } = adminsRes;

  if (keyError) {
    if (keyError.code === "23505") {
      // Another concurrent request won the race; return that payment
      const { data: raceDuplicate } = await supabase
        .from("payments")
        .select("*")
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();
      if (raceDuplicate) {
        return {
          payment: {
            id:           raceDuplicate.id,
            customer_id:  raceDuplicate.customer_id,
            account_id:   raceDuplicate.account_id,
            amount:       raceDuplicate.amount,
            payment_date: raceDuplicate.payment_date,
            status:       raceDuplicate.status,
            submitted_by: raceDuplicate.created_by,
          },
          notificationCreated: false,
          duplicate: true,
        };
      }
    }
    // Key update failed non-fatally — log and continue; payment exists and is valid
    logger.warn("StaffService.submitStaffCollection", "Idempotency key update", keyError);
  }

  const paymentSummary = {
    id:             paymentId,
    customer_id:    customer.id,
    customer_name:  customer.full_name,
    customer_code:  customer.customer_code,
    account_id:     account.id,
    account_number: account.account_number,
    scheme:         account.scheme,
    amount:         numericAmount,
    payment_date,
    status:         "PENDING",
    submitted_by:   staffUserId,
  };

  if (adminsError) {
    logger.error("StaffService.submitStaffCollection", "Admin fetch", adminsError);
    return { payment: paymentSummary, notificationCreated: false };
  }

  const staffName       = staffProfile.full_name || staffProfile.username || "Staff";
  const notificationRows = (admins || []).map((admin) => ({
    recipient_id: admin.id,
    payment_id:   paymentId,
    type:         "PAYMENT_SUBMITTED",
    title:        "New Collection",
    message:      `${staffName} submitted ₹${numericAmount} for ${customer.full_name}`,
    is_read:      false,
  }));

  let notificationCreated = false;

  // Notification insert and audit write are independent — run in parallel.
  const [notifRes, submitAudit] = await Promise.all([
    notificationRows.length > 0
      ? supabase.from("notifications").insert(notificationRows)
      : Promise.resolve({ error: null }),
    logAction({
      actorId:    staffUserId,
      actorRole:  "STAFF",
      action:     ACTIONS.PAYMENT_SUBMIT,
      entityType: "payments",
      entityId:   paymentId,
      metadata:   {
        customer_id: customer_id,
        account_id:  account_id,
        amount:      numericAmount,
        status:      "PENDING",
      },
    }),
  ]);

  const { error: notifErr } = notifRes;
  if (notifErr) {
    logger.error("StaffService.submitStaffCollection", "Notification insert", notifErr);
  } else if (notificationRows.length > 0) {
    notificationCreated = true;
  }

  return { payment: paymentSummary, notificationCreated, duplicate: false, audit_persisted: submitAudit.persisted };
}

// ─── listStaffCollections ─────────────────────────────────────────────────────

const ALLOWED_STATUSES = ["PENDING", "APPROVED", "REJECTED", "REVERSED"];

/**
 * Staff: list own submitted collections.
 *
 * Performance fix vs original:
 *   Old code ran 2 extra DB round trips PER payment (N×2 queries for a page of 20
 *   = up to 40 extra calls). Now fetches unique customerIds and accountIds in
 *   TWO batch queries and assembles the result in memory.
 *
 * @returns {{ collections, pagination }}
 */
async function listStaffCollections(staffId, { status, page = 1, limit = 20 }) {
  const pageNumber  = Math.max(Number(page)  || 1,  1);
  const limitNumber = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const from        = (pageNumber - 1) * limitNumber;
  const to          = from + limitNumber - 1;

  if (status && !ALLOWED_STATUSES.includes(status)) {
    throw new AppError(
      "Invalid status. Allowed: PENDING, APPROVED, REJECTED, REVERSED",
      400
    );
  }

  let query = supabase
    .from("payments")
    .select(`
      id, customer_id, account_id, amount, payment_date, status,
      submitted_at, approved_at, rejected_at, reversed_at,
      rejection_reason, reversal_reason, receipt_number,
      created_at, updated_at
    `, { count: "exact" })
    .eq("created_by", staffId)   // OWNERSHIP: only collections this staff submitted
    .order("created_at", { ascending: false })
    .range(from, to);

  if (status) {
    query = query.eq("status", status);
  }

  const { data: payments, error: paymentError, count } = await query;

  if (paymentError) {
    logger.error("StaffService.listStaffCollections", paymentError);
    throw new AppError("Failed to fetch collections", 500);
  }

  const rows = payments || [];

  if (rows.length === 0) {
    return {
      collections: [],
      pagination:  { page: pageNumber, limit: limitNumber, total: 0, totalPages: 0 },
    };
  }

  // ── Batch-fetch customers ─────────────────────────────────────────────────
  const uniqueCustomerIds = [...new Set(rows.map((p) => p.customer_id).filter(Boolean))];
  const uniqueAccountIds  = [...new Set(rows.map((p) => p.account_id).filter(Boolean))];

  let customerMap = new Map();
  let accountMap  = new Map();

  // Guard empty ID arrays: .in("id", []) is not a guaranteed no-op across
  // PostgREST versions, so skip the call entirely when there is nothing to fetch.
  // Both batch fetches run in parallel.
  const [custBatch, accBatch] = await Promise.all([
    uniqueCustomerIds.length > 0
      ? supabase
          .from("customers")
          .select("id, customer_code, full_name, phone")
          .in("id", uniqueCustomerIds)
      : Promise.resolve({ data: null, error: null }),
    uniqueAccountIds.length > 0
      ? supabase
          .from("customer_accounts")
          .select("id, account_number, scheme, account_name, collection_amount, frequency")
          .in("id", uniqueAccountIds)
      : Promise.resolve({ data: null, error: null }),
  ]);

  const { data: customers, error: custErr } = custBatch;
  const { data: accounts,  error: accErr }  = accBatch;

  if (custErr) {
    logger.error("StaffService.listStaffCollections", "Batch customers", custErr);
    throw new AppError("Failed to fetch customer details", 500);
  }
  if (accErr) {
    logger.error("StaffService.listStaffCollections", "Batch accounts", accErr);
    throw new AppError("Failed to fetch account details", 500);
  }

  if (customers) customerMap = new Map(customers.map((c) => [c.id, c]));
  if (accounts)  accountMap  = new Map(accounts.map((a) => [a.id, a]));

  // ── Batch-fetch accounts ──────────────────────────────────────────────────
  const collections = rows.map((payment) => ({
    id:               payment.id,
    customer:         customerMap.get(payment.customer_id) || null,
    account:          accountMap.get(payment.account_id)   || null,
    amount:           payment.amount,
    payment_date:     payment.payment_date,
    status:           payment.status,
    receipt_number:   payment.receipt_number,
    submitted_at:     payment.submitted_at,
    approved_at:      payment.approved_at,
    rejected_at:      payment.rejected_at,
    reversed_at:      payment.reversed_at,
    rejection_reason: payment.rejection_reason,
    reversal_reason:  payment.reversal_reason,
    created_at:       payment.created_at,
    updated_at:       payment.updated_at,
  }));

  const total      = count || 0;
  const totalPages = total === 0 ? 0 : Math.ceil(total / limitNumber);

  return {
    collections,
    pagination: { page: pageNumber, limit: limitNumber, total, totalPages },
  };
}

// ─── getStaffCollectionDetails ────────────────────────────────────────────────

/**
 * Staff: full detail of one collection they submitted.
 * The `.eq("created_by", staffId)` enforces ownership.
 * @returns {object} collection
 */
async function getStaffCollectionDetails(paymentId, staffId) {
  if (!paymentId) throw new AppError("Payment ID is required", 400);

  // UUID format guard — prevents Supabase from receiving a malformed value
  if (!UUID_RE.test(paymentId)) {
    throw new AppError("Invalid payment ID — must be a UUID", 400);
  }

  const { data: payment, error: paymentError } = await supabase
    .from("payments")
    .select(`
      id, customer_id, account_id, amount, payment_date, status,
      reference_number, receipt_number, notes,
      submitted_at, approved_at, rejected_at, reversed_at,
      rejection_reason, reversal_reason,
      created_at, updated_at, created_by, approved_by, rejected_by, reversed_by
    `)
    .eq("id", paymentId)
    .eq("created_by", staffId)   // OWNERSHIP: staff sees only their own submission
    .single();

  if (paymentError) {
    // PGRST116 = no rows matched (either non-existent or not owned by this staff)
    if (paymentError.code === "PGRST116") throw new AppError("Collection not found", 404);
    logger.error("StaffService.getStaffCollectionDetails", "Payment lookup", paymentError);
    throw new AppError("Failed to fetch collection", 500);
  }

  if (!payment) throw new AppError("Collection not found", 404);

  // Customer + account in parallel — both keyed off the payment row.
  const [custRes, accRes] = await Promise.all([
    supabase
      .from("customers")
      .select("id, customer_code, full_name, phone, alternate_phone, status")
      .eq("id", payment.customer_id)
      .single(),
    supabase
      .from("customer_accounts")
      .select(`
        id, account_number, scheme, account_name,
        collection_amount, frequency, start_date, maturity_date, status
      `)
      .eq("id", payment.account_id)
      .eq("customer_id", payment.customer_id)
      .single(),
  ]);

  const { data: customer, error: customerError } = custRes;
  const { data: account,  error: accountError }  = accRes;

  if (customerError || !customer) throw new AppError("Customer not found", 404);
  if (accountError || !account)   throw new AppError("Account not found", 404);

  return {
    id:               payment.id,
    customer,
    account,
    amount:           payment.amount,
    payment_date:     payment.payment_date,
    status:           payment.status,
    reference_number: payment.reference_number,
    receipt_number:   payment.receipt_number,
    notes:            payment.notes,
    submitted_at:     payment.submitted_at,
    approved_at:      payment.approved_at,
    rejected_at:      payment.rejected_at,
    reversed_at:      payment.reversed_at,
    rejection_reason: payment.rejection_reason,
    reversal_reason:  payment.reversal_reason,
    created_at:       payment.created_at,
    updated_at:       payment.updated_at,
  };
}

// ─── getStaffDashboardSummary ─────────────────────────────────────────────────

/**
 * Staff dashboard: collection counts and amounts for the logged-in staff member.
 *
 * Business rules enforced:
 *   - Counts and amounts are ALWAYS scoped to staffId (created_by = staffId).
 *   - PENDING collections are counted separately — not added to approved total.
 *   - REVERSED collections are shown but do not count toward approved total.
 *   - Today is calculated in IST (Asia/Kolkata) to match admin dashboard.
 *
 * @param {string} staffId  req.user.id
 * @returns {object} dashboard summary
 */
async function getStaffDashboardSummary(staffId) {
  // Fetch all payments for this staff member (no pagination — aggregate only)
  const { data: payments, error } = await supabase
    .from("payments")
    .select("id, amount, status, payment_date")
    .eq("created_by", staffId);

  if (error) {
    logger.error("StaffService.getStaffDashboardSummary", error);
    throw new AppError("Failed to fetch dashboard summary", 500);
  }

  const rows = payments || [];

  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
  }).format(new Date());

  // Totals
  let totalSubmitted   = 0;
  let pendingCount     = 0;
  let approvedCount    = 0;
  let rejectedCount    = 0;
  let reversedCount    = 0;
  let pendingAmount    = 0;
  let approvedAmount   = 0;
  let rejectedAmount   = 0;
  let reversedAmount   = 0;
  let todayCount       = 0;
  let todayAmount      = 0;

  for (const p of rows) {
    const amt = Number(p.amount) || 0;
    totalSubmitted++;

    if (p.payment_date === today) {
      todayCount++;
      if (p.status !== "REVERSED") todayAmount += amt;
    }

    switch (p.status) {
      case "PENDING":
        pendingCount++;
        pendingAmount += amt;
        break;
      case "APPROVED":
        approvedCount++;
        approvedAmount += amt;
        break;
      case "REJECTED":
        rejectedCount++;
        rejectedAmount += amt;
        break;
      case "REVERSED":
        reversedCount++;
        reversedAmount += amt;
        break;
    }
  }

  return {
    total_submitted: totalSubmitted,
    today: {
      date:              today,
      collections_count: todayCount,
      collections_amount: todayAmount,
    },
    by_status: {
      pending:  { count: pendingCount,  amount: pendingAmount  },
      approved: { count: approvedCount, amount: approvedAmount },
      rejected: { count: rejectedCount, amount: rejectedAmount },
      reversed: { count: reversedCount, amount: reversedAmount },
    },
  };
}

// ─── getStaffRecentCollections ────────────────────────────────────────────────

/**
 * Staff dashboard: recent submissions (most recent N, scoped to this staff).
 * @param {string} staffId
 * @param {number} limit   max 20
 * @returns {Array} collections
 */
async function getStaffRecentCollections(staffId, limit = 10) {
  limit = Math.min(Math.max(Number.parseInt(limit, 10) || 10, 1), 20);

  const { data: payments, error } = await supabase
    .from("payments")
    .select(`
      id, customer_id, account_id, amount, payment_date, status,
      receipt_number, submitted_at, approved_at, rejected_at, created_at
    `)
    .eq("created_by", staffId)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    logger.error("StaffService.getStaffRecentCollections", error);
    throw new AppError("Failed to fetch recent collections", 500);
  }

  const rows = payments || [];
  if (rows.length === 0) return [];

  // Batch-fetch customers + accounts in two queries
  const customerIds = [...new Set(rows.map((p) => p.customer_id).filter(Boolean))];
  const accountIds  = [...new Set(rows.map((p) => p.account_id).filter(Boolean))];

  let customerMap = new Map();
  let accountMap  = new Map();

  // Skip the batch call when there are no IDs to fetch (empty .in() guard).
  // Both batch fetches run in parallel.
  const [custBatch, accBatch] = await Promise.all([
    customerIds.length > 0
      ? supabase
          .from("customers")
          .select("id, customer_code, full_name")
          .in("id", customerIds)
      : Promise.resolve({ data: null, error: null }),
    accountIds.length > 0
      ? supabase
          .from("customer_accounts")
          .select("id, account_number, scheme, account_name")
          .in("id", accountIds)
      : Promise.resolve({ data: null, error: null }),
  ]);

  const { data: customers, error: custErr } = custBatch;
  const { data: accounts,  error: accErr }  = accBatch;

  if (custErr) {
    logger.error("StaffService.getStaffRecentCollections", "Batch customers", custErr);
    throw new AppError("Failed to fetch customer details", 500);
  }
  if (accErr) {
    logger.error("StaffService.getStaffRecentCollections", "Batch accounts", accErr);
    throw new AppError("Failed to fetch account details", 500);
  }

  if (customers) customerMap = new Map(customers.map((c) => [c.id, c]));
  if (accounts)  accountMap  = new Map(accounts.map((a) => [a.id, a]));

  return rows.map((p) => ({
    id:             p.id,
    customer:       customerMap.get(p.customer_id) || null,
    account:        accountMap.get(p.account_id)   || null,
    amount:         Number(p.amount),
    payment_date:   p.payment_date,
    status:         p.status,
    receipt_number: p.receipt_number,
    submitted_at:   p.submitted_at,
    approved_at:    p.approved_at,
    rejected_at:    p.rejected_at,
    created_at:     p.created_at,
  }));
}

module.exports = {
  createStaff,
  listStaffCustomers,
  getStaffCustomerDetails,
  submitStaffCollection,
  listStaffCollections,
  getStaffCollectionDetails,
  getStaffDashboardSummary,
  getStaffRecentCollections,
};

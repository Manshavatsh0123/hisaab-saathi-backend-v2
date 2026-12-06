/**
 * payment.service.js
 *
 * Business logic for all payment / collection operations.
 * No req/res. Throws AppError for expected failures.
 */

const supabase = require("../config/supabase");
const { AppError } = require("../utils/api-response");
const logger = require("../utils/logger");
const { logAction, ACTIONS } = require("./audit.service");
const { invalidateSummaryCache } = require("./admin.service");
const { invalidateCustomerSummaryCache } = require("./customer.service");

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ─── addAdminCollection ───────────────────────────────────────────────────────

/**
 * Admin creates a collection that is immediately APPROVED.
 *
 * @param {string} customerId
 * @param {string} accountId
 * @param {object} fields   – { amount, payment_date, reference_number?, notes? }
 * @param {string} adminId
 * @param {string} idempotencyKey
 * @returns {{ payment, duplicate: boolean }}
 */
async function addAdminCollection(customerId, accountId, fields, adminId, idempotencyKey) {
  const { amount, payment_date, reference_number, notes } = fields;

  // Validate idempotency key
  if (!idempotencyKey) {
    throw new AppError("Idempotency key is required", 400);
  }
  if (!UUID_RE.test(idempotencyKey)) {
    throw new AppError("Invalid idempotency key — must be a valid UUID", 400);
  }

  // Validate amount
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new AppError("Amount must be a positive number", 400);
  }

  // Validate date
  if (!payment_date || Number.isNaN(new Date(payment_date).getTime())) {
    throw new AppError("Invalid payment date", 400);
  }

  // Customer, account, and idempotency checks are independent — one parallel
  // wave. Verification order after the results is unchanged.
  const [custRes, accRes, idemRes] = await Promise.all([
    supabase
      .from("customers")
      .select("id, full_name, customer_code, status")
      .eq("id", customerId)
      .single(),
    supabase
      .from("customer_accounts")
      .select("id, customer_id, account_number, scheme, account_name, collection_amount, frequency, status")
      .eq("id", accountId)
      .eq("customer_id", customerId)
      .single(),
    supabase
      .from("payments")
      .select("*")
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle(),
  ]);

  const { data: customer, error: customerError } = custRes;
  const { data: account, error: accountError } = accRes;
  const { data: existingPayment, error: idempotencyError } = idemRes;

  if (customerError || !customer) {
    throw new AppError("Customer not found", 404);
  }
  if (customer.status !== "ACTIVE") {
    throw new AppError("Customer is not active", 400);
  }

  if (accountError || !account) {
    throw new AppError("Customer account not found", 404);
  }
  if (account.status !== "ACTIVE") {
    throw new AppError("Customer account is not active", 400);
  }

  if (idempotencyError) {
    logger.error("PaymentService.addAdminCollection", "Idempotency check", idempotencyError);
    throw new AppError("Failed to verify payment request", 500);
  }

  if (existingPayment) {
    return { payment: existingPayment, duplicate: true };
  }

  // Insert payment as APPROVED
  const receiptNumber = `RCPT-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

  const { data: payment, error: paymentError } = await supabase
    .from("payments")
    .insert({
      customer_id:    customerId,
      account_id:     accountId,
      amount:         numericAmount,
      payment_date,
      reference_number: reference_number || null,
      status:          "APPROVED",
      created_by:      adminId,
      approved_by:     adminId,
      approved_at:     new Date().toISOString(),
      receipt_number:  receiptNumber,
      notes:           notes || null,
      idempotency_key: idempotencyKey,
    })
    .select()
    .single();

  if (paymentError) {
    // Race-condition duplicate — unique violation
    if (paymentError.code === "23505") {
      const { data: raceDuplicate } = await supabase
        .from("payments")
        .select("*")
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();

      if (raceDuplicate) {
        return { payment: raceDuplicate, duplicate: true };
      }

      throw new AppError("This collection has already been submitted", 409);
    }

    logger.error("PaymentService.addAdminCollection", "Insert", paymentError);
    throw new AppError("Failed to add collection", 500);
  }

  // New APPROVED payment — drop the cached dashboard summary.
  invalidateSummaryCache();
  invalidateCustomerSummaryCache(customerId);

  // Persistent audit log — failure is flagged in the return value, never silent.
  const submitAudit = await logAction({
    actorId:    adminId,
    actorRole:  "ADMIN",
    action:     ACTIONS.PAYMENT_SUBMIT,
    entityType: "payments",
    entityId:   payment.id,
    metadata:   {
      customer_id: customerId,
      account_id:  accountId,
      amount:      numericAmount,
      status:      "APPROVED",
      direct:      true,
    },
  });

  return { payment, duplicate: false, audit_persisted: submitAudit.persisted };
}

// ─── getPaymentHistory ────────────────────────────────────────────────────────

/**
 * Admin: payment history for a specific account.
 * @returns {{ account, payments }}
 */
async function getPaymentHistory(customerId, accountId) {
  const { data: account, error: accountError } = await supabase
    .from("customer_accounts")
    .select("id, customer_id, account_number, scheme, account_name")
    .eq("id", accountId)
    .eq("customer_id", customerId)
    .single();

  if (accountError || !account) {
    throw new AppError("Customer account not found", 404);
  }

  const { data: payments, error: paymentsError } = await supabase
    .from("payments")
    .select(`
      id, customer_id, account_id, amount, payment_date,
      reference_number, status, created_by, approved_by,
      rejected_by, reversed_by, submitted_at, approved_at,
      rejected_at, reversed_at, rejection_reason, reversal_reason,
      receipt_number, notes, created_at, updated_at
    `)
    .eq("customer_id", customerId)
    .eq("account_id", accountId)
    .order("payment_date", { ascending: false })
    .order("created_at", { ascending: false });

  if (paymentsError) {
    logger.error("PaymentService.getPaymentHistory", paymentsError);
    throw new AppError("Failed to fetch payment history", 500);
  }

  return { account, payments: payments || [] };
}

// ─── getAdminCollections ──────────────────────────────────────────────────────

const ALLOWED_STATUSES = ["APPROVED", "PENDING", "REJECTED", "REVERSED"];

/**
 * Admin: paginated list of all collections with joins.
 * @returns {{ collections, pagination }}
 */
async function getAdminCollections({ status, page = 1, limit = 20 }) {
  page  = Math.max(parseInt(page,  10) || 1, 1);
  limit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);

  if (status && status.trim()) {
    const s = status.trim().toUpperCase();
    if (!ALLOWED_STATUSES.includes(s)) {
      throw new AppError(
        "Invalid status. Allowed values: APPROVED, PENDING, REJECTED, REVERSED",
        400
      );
    }
  }

  const from = (page - 1) * limit;
  const to   = from + limit - 1;

  let query = supabase
    .from("payments")
    .select(`
      id, amount, payment_date, status, receipt_number,
      reference_number, notes, created_at,
      submitted_at, approved_at, rejected_at, reversed_at,

      customer:customers ( id, customer_code, full_name, phone ),
      account:customer_accounts!payments_account_id_fkey ( id, account_number, scheme, account_name ),
      creator:profiles!payments_created_by_fkey ( id, username, full_name )
    `, { count: "exact" });

  if (status && status.trim()) {
    query = query.eq("status", status.trim().toUpperCase());
  }

  const { data, error, count } = await query
    .order("payment_date", { ascending: false })
    .order("created_at",   { ascending: false })
    .range(from, to);

  if (error) {
    logger.error("PaymentService.getAdminCollections", error);
    throw new AppError("Failed to fetch collections", 500);
  }

  const total      = count || 0;
  const totalPages = Math.ceil(total / limit);

  const collections = (data || []).map((p) => ({
    payment_id:       p.id,
    customer:         p.customer,
    account:          p.account,
    amount:           p.amount,
    payment_date:     p.payment_date,
    status:           p.status,
    receipt_number:   p.receipt_number,
    reference_number: p.reference_number,
    notes:            p.notes,
    created_by:       p.creator,
    created_at:       p.created_at,
    submitted_at:     p.submitted_at,
    approved_at:      p.approved_at,
    rejected_at:      p.rejected_at,
    reversed_at:      p.reversed_at,
  }));

  return { collections, pagination: { page, limit, total, totalPages } };
}

// ─── getAdminCollectionDetails ────────────────────────────────────────────────

/**
 * Admin: full detail of a single collection including actor profiles.
 * @returns {object} collection
 */
async function getAdminCollectionDetails(paymentId) {
  if (!UUID_RE.test(paymentId)) {
    throw new AppError("Invalid payment ID", 400);
  }

  const { data: payment, error: paymentError } = await supabase
    .from("payments")
    .select(`
      id, customer_id, account_id, amount, payment_date,
      reference_number, status, created_by, approved_by,
      rejected_by, reversed_by, submitted_at, approved_at,
      rejected_at, reversed_at, rejection_reason, reversal_reason,
      receipt_number, notes, created_at, updated_at
    `)
    .eq("id", paymentId)
    .single();

  if (paymentError) {
    if (paymentError.code === "PGRST116") throw new AppError("Collection not found", 404);
    logger.error("PaymentService.getAdminCollectionDetails", paymentError);
    throw new AppError("Failed to fetch collection", 500);
  }

  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .select("id, customer_code, full_name, phone, alternate_phone, status")
    .eq("id", payment.customer_id)
    .single();

  if (customerError) {
    throw new AppError("Failed to fetch customer details", 500);
  }

  const { data: account, error: accountError } = await supabase
    .from("customer_accounts")
    .select(`
      id, customer_id, account_number, scheme, account_name,
      collection_amount, frequency, start_date, maturity_date, previous_paid, status
    `)
    .eq("id", payment.account_id)
    .eq("customer_id", payment.customer_id)
    .single();

  if (accountError) {
    throw new AppError("Failed to fetch account details", 500);
  }

  // Fetch profiles for all actors in one query
  const profileIds = [
    payment.created_by,
    payment.approved_by,
    payment.rejected_by,
    payment.reversed_by,
  ].filter(Boolean);

  let profileMap = new Map();

  if (profileIds.length > 0) {
    const { data: profileData, error: profileError } = await supabase
      .from("profiles")
      .select("id, username, full_name, role")
      .in("id", profileIds);

    if (profileError) {
      throw new AppError("Failed to fetch user details", 500);
    }

    profileMap = new Map((profileData || []).map((p) => [p.id, p]));
  }

  const findProfile = (id) => (id ? (profileMap.get(id) || null) : null);

  return {
    payment_id: payment.id,
    customer,
    account,
    payment: {
      amount:           payment.amount,
      payment_date:     payment.payment_date,
      status:           payment.status,
      reference_number: payment.reference_number,
      receipt_number:   payment.receipt_number,
      notes:            payment.notes,
    },
    created_by:  findProfile(payment.created_by),
    approved_by: findProfile(payment.approved_by),
    rejected_by: findProfile(payment.rejected_by),
    reversed_by: findProfile(payment.reversed_by),
    timeline: {
      submitted_at: payment.submitted_at,
      approved_at:  payment.approved_at,
      rejected_at:  payment.rejected_at,
      reversed_at:  payment.reversed_at,
    },
    reasons: {
      rejection_reason: payment.rejection_reason,
      reversal_reason:  payment.reversal_reason,
    },
    created_at: payment.created_at,
    updated_at: payment.updated_at,
  };
}

module.exports = {
  addAdminCollection,
  getPaymentHistory,
  getAdminCollections,
  getAdminCollectionDetails,
};

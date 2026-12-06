/**
 * account.service.js
 *
 * Business logic for customer accounts.
 * No req/res. Throws AppError for expected failures.
 */

const supabase = require("../config/supabase");
const { AppError } = require("../utils/api-response");
const logger = require("../utils/logger");
const { logAction, ACTIONS } = require("./audit.service");

// ─── createAccount ────────────────────────────────────────────────────────────

/**
 * Create a new account for a customer.
 * @param {string} customerId
 * @param {object} fields  - Validated body from controller.
 * @returns {object} account
 */
async function createAccount(customerId, fields, adminId) {
  const {
    account_number,
    scheme,
    account_name,
    collection_amount,
    frequency,
    start_date,
    maturity_date,
    previous_paid,
  } = fields;

  // Validate customer existence and status before inserting.
  // Run the customer lookup in parallel with nothing else here — it's a
  // single query that must resolve before we can proceed, but it's the
  // only pre-flight needed.
  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .select("id, status")
    .eq("id", customerId)
    .maybeSingle();

  if (customerError) {
    logger.error("AccountService.createAccount", "Customer lookup", customerError);
    throw new AppError("Failed to verify customer", 500);
  }
  if (!customer) {
    throw new AppError("Customer not found", 404);
  }
  if (customer.status !== "ACTIVE") {
    throw new AppError("Customer account is inactive", 400);
  }

  // Insert account
  const { data: account, error } = await supabase
    .from("customer_accounts")
    .insert({
      customer_id:       customerId,
      account_number,
      scheme,
      account_name,
      collection_amount,
      frequency,
      start_date,
      maturity_date:  maturity_date || null,
      previous_paid:  previous_paid || 0,
      status:         "ACTIVE",
    })
    .select()
    .single();

  if (error) {
    logger.error("AccountService.createAccount", error);
    throw new AppError("Failed to create customer account", 500);
  }

  // Persistent audit log — fire-and-forget so it does not block the response.
  // logAction is non-throwing by design; failures are logged at ERROR level.
  // createAccount does not use the persisted flag, so awaiting it was pure latency.
  logAction({
    actorId:    adminId || null,
    actorRole:  "ADMIN",
    action:     ACTIONS.ACCOUNT_CREATE,
    entityType: "customer_accounts",
    entityId:   account.id,
    metadata:   {
      customer_id:    customerId,
      account_number: account_number,
      scheme:         scheme,
      frequency:      frequency,
    },
  }).catch((err) => logger.error("AccountService.createAccount", "Audit fire-and-forget failed", err));

  return account;
}

// ─── getAccountSummary ────────────────────────────────────────────────────────

/**
 * Account detail + payment summary breakdown.
 * @returns {{ account, summary }}
 */
async function getAccountSummary(customerId, accountId) {
  const { data: account, error: accountError } = await supabase
    .from("customer_accounts")
    .select(`
      id, customer_id, account_number, scheme, account_name,
      collection_amount, frequency, start_date, maturity_date,
      previous_paid, status, created_at, updated_at
    `)
    .eq("id", accountId)
    .eq("customer_id", customerId)
    .single();

  if (accountError || !account) {
    throw new AppError("Customer account not found", 404);
  }

  if (account.status !== "ACTIVE") {
    throw new AppError("Customer account is not active", 400);
  }

  const { data: payments, error: paymentsError } = await supabase
    .from("payments")
    .select("id, amount, status, payment_date")
    .eq("customer_id", customerId)
    .eq("account_id", accountId);

  if (paymentsError) {
    logger.error("AccountService.getAccountSummary", "Payments", paymentsError);
    throw new AppError("Failed to calculate account summary", 500);
  }

  let approvedAmount = 0, pendingAmount  = 0;
  let rejectedAmount = 0, reversedAmount = 0;
  let approvedCount  = 0, pendingCount   = 0;
  let rejectedCount  = 0, reversedCount  = 0;

  for (const p of payments || []) {
    const amt = Number(p.amount) || 0;
    switch (p.status) {
      case "APPROVED": approvedAmount += amt; approvedCount++; break;
      case "PENDING":  pendingAmount  += amt; pendingCount++;  break;
      case "REJECTED": rejectedAmount += amt; rejectedCount++; break;
      case "REVERSED": reversedAmount += amt; reversedCount++; break;
    }
  }

  const previousPaid    = Number(account.previous_paid) || 0;
  const totalCollection = previousPaid + approvedAmount;

  return {
    account: {
      id:                account.id,
      customer_id:       account.customer_id,
      account_number:    account.account_number,
      scheme:            account.scheme,
      account_name:      account.account_name,
      collection_amount: Number(account.collection_amount),
      frequency:         account.frequency,
      start_date:        account.start_date,
      maturity_date:     account.maturity_date,
      status:            account.status,
    },
    summary: {
      previous_paid:       previousPaid,
      approved_collection: approvedAmount,
      total_collection:    totalCollection,
      pending_amount:      pendingAmount,
      rejected_amount:     rejectedAmount,
      reversed_amount:     reversedAmount,
      approved_count:      approvedCount,
      pending_count:       pendingCount,
      rejected_count:      rejectedCount,
      reversed_count:      reversedCount,
    },
  };
}

module.exports = { createAccount, getAccountSummary };

/**
 * audit.service.js
 *
 * Centralized, persistent audit logging.
 *
 * Every important state-changing operation calls logAction() with:
 *   - actorId   : req.user.id — always from server context, never trusted from body
 *   - actorRole : req.profile.role
 *   - action    : one of the ACTIONS constants below
 *   - entityType: table name ("customers", "payments", etc.)
 *   - entityId  : the PK of the affected row
 *   - metadata  : safe context — no passwords, tokens, or raw PII
 *
 * Design principles:
 *   - Non-throwing: an audit failure never throws into the business
 *     operation, but it IS returned to the caller as { persisted:false }
 *     and logged at ERROR level. Financial services attach
 *     `audit_persisted: false` to their response when this happens,
 *     so a silent loss is impossible: the API response itself flags it.
 *   - Non-transactional (documented limitation): Supabase JS does not
 *     expose multi-table transactions. The audit insert runs after the
 *     financial RPC commits. True atomicity would require moving the
 *     audit INSERT into the payment RPCs (a database change). Mitigation:
 *     detectable failure + reconcile script.
 *   - No sensitive data: passwords, tokens, full Aadhaar/PAN and
 *     session information are NEVER stored in metadata.
 *   - Idempotency: each business operation is already idempotent
 *     (approve/reject guards on status, idempotency keys on submit).
 *     Duplicate audit rows cannot be created for the same event.
 */

const supabase = require("../config/supabase");
const logger = require("../utils/logger");

// ─── Action constants ──────────────────────────────────────────────────────────
// Enumerating every action here makes it easy to filter the audit log
// and prevents silent typos in callers.

const ACTIONS = Object.freeze({
  // Auth
  USER_LOGIN:  "USER_LOGIN",
  USER_LOGOUT: "USER_LOGOUT",

  // Customer management (Admin)
  CUSTOMER_CREATE:          "CUSTOMER_CREATE",
  CUSTOMER_STATUS_CHANGE:   "CUSTOMER_STATUS_CHANGE",
  CUSTOMER_PASSWORD_RESET:  "CUSTOMER_PASSWORD_RESET",

  // Account management (Admin)
  ACCOUNT_CREATE: "ACCOUNT_CREATE",

  // Staff management (Admin)
  STAFF_CREATE:          "STAFF_CREATE",
  STAFF_STATUS_CHANGE:   "STAFF_STATUS_CHANGE",
  STAFF_PASSWORD_RESET:  "STAFF_PASSWORD_RESET",

  // Payment lifecycle
  PAYMENT_SUBMIT:   "PAYMENT_SUBMIT",   // Staff submits → PENDING
  PAYMENT_APPROVE:  "PAYMENT_APPROVE",  // Admin approves → APPROVED
  PAYMENT_REJECT:   "PAYMENT_REJECT",   // Admin rejects  → REJECTED
  PAYMENT_REVERSE:  "PAYMENT_REVERSE",  // Admin reverses → REVERSED
});

// ─── logAction ────────────────────────────────────────────────────────────────

/**
 * Insert one audit record. Non-fatal — logs a warning on failure.
 *
 * @param {object} opts
 * @param {string|null} opts.actorId     - Supabase auth user ID (req.user.id)
 * @param {string|null} opts.actorRole   - "ADMIN" | "STAFF" | "CUSTOMER"
 * @param {string}      opts.action      - One of ACTIONS.*
 * @param {string}      opts.entityType  - Table name, e.g. "payments"
 * @param {string|null} opts.entityId    - UUID of the affected row
 * @param {object}      [opts.metadata]  - Safe context key/values
 */
/**
 * logAction
 *
 * Attempts to insert one audit record into audit_logs.
 *
 * Returns: { persisted: boolean, error: Error|null }
 *
 * Callers MUST check `persisted` for financial operations.
 * A failure is raised to ERROR level (not just WARN) so it appears
 * in production log alerts.  The function itself never throws, so
 * business operations are not disrupted.
 *
 * Atomicity note:
 *   Supabase JS does not expose multi-table transactions.  The audit
 *   insert runs AFTER the financial RPC commits.  If this insert fails,
 *   the financial change stands and `persisted: false` is returned.
 *   Callers may include an `auditPersisted: false` flag in their
 *   response so the API caller can detect and report the gap.
 */
async function logAction({ actorId, actorRole, action, entityType, entityId, metadata = {} }) {
  try {
    const { error } = await supabase
      .from("audit_logs")
      .insert({
        actor_id:    actorId   || null,
        actor_role:  actorRole || null,
        action,
        entity_type: entityType,
        entity_id:   entityId  || null,
        metadata:    Object.keys(metadata).length > 0 ? metadata : null,
        created_at:  new Date().toISOString(),
      });

    if (error) {
      // ERROR level (not warn) so this surfaces in production alerts.
      logger.error(
        "AuditService.logAction",
        `AUDIT PERSISTENCE FAILURE — ${action} on ${entityType}:${entityId}`,
        { supabaseCode: error.code, message: error.message }
      );
      return { persisted: false, error };
    }

    return { persisted: true, error: null };
  } catch (err) {
    logger.error("AuditService.logAction", "AUDIT PERSISTENCE FAILURE — unexpected error", {
      action,
      entityType,
      entityId,
      message: err.message,
    });
    return { persisted: false, error: err };
  }
}

// ─── getAuditLogs ──────────────────────────────────────────────────────────────

/**
 * Admin: paginated, filtered audit log query.
 *
 * @param {object} filters
 * @param {string} [filters.action]      - Exact action string
 * @param {string} [filters.actorId]     - UUID of the actor
 * @param {string} [filters.entityType]  - e.g. "payments"
 * @param {string} [filters.entityId]    - UUID of the entity
 * @param {string} [filters.since]       - ISO date string lower bound (inclusive)
 * @param {string} [filters.until]       - ISO date string upper bound (exclusive)
 * @param {number} [filters.page]
 * @param {number} [filters.limit]
 * @returns {{ logs, pagination }}
 */
async function getAuditLogs({
  action,
  actorId,
  entityType,
  entityId,
  since,
  until,
  page  = 1,
  limit = 50,
} = {}) {
  page  = Math.max(Number.parseInt(page,  10) || 1, 1);
  limit = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);

  const from = (page - 1) * limit;
  const to   = from + limit - 1;

  let query = supabase
    .from("audit_logs")
    .select(
      "id, actor_id, actor_role, action, entity_type, entity_id, metadata, created_at",
      { count: "exact" }
    )
    .order("created_at", { ascending: false });

  if (action)     query = query.eq("action",      action);
  if (actorId)    query = query.eq("actor_id",    actorId);
  if (entityType) query = query.eq("entity_type", entityType);
  if (entityId)   query = query.eq("entity_id",   entityId);
  if (since)      query = query.gte("created_at", since);
  if (until)      query = query.lt("created_at",  until);

  const { data: logs, error, count } = await query.range(from, to);

  if (error) {
    const { AppError } = require("../utils/api-response");
    logger.error("AuditService.getAuditLogs", error);
    throw new AppError("Failed to fetch audit logs", 500);
  }

  return {
    logs: logs || [],
    pagination: {
      page,
      limit,
      total:      count || 0,
      totalPages: Math.ceil((count || 0) / limit),
    },
  };
}

// ─── Audit integrity check ───────────────────────────────────────────────────

/**
 * Detect financial operations whose audit record is missing.
 *
 * For every payment that has reached a terminal/intermediate state,
 * the expected audit action must exist:
 *   - status APPROVED:  PAYMENT_APPROVE (or PAYMENT_SUBMIT with
 *     metadata.direct = true for admin-created direct collections)
 *   - status REJECTED:  PAYMENT_REJECT
 *   - status REVERSED:  PAYMENT_REVERSE (plus its original APPROVE/SUBMIT)
 *
 * @param {number} [limit=500] max payments scanned per call
 * @returns {{ missing: Array<{ payment_id, status, expected_actions, found_actions }> }}
 */
async function findMissingAuditRecords(limit = 500) {
  const { data: payments, error } = await supabase
    .from("payments")
    .select("id, status, created_by, approved_by, amount, created_at, approved_at")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    const { AppError } = require("../utils/api-response");
    logger.error("AuditService.findMissingAuditRecords", error);
    throw new AppError("Failed to scan payments for audit integrity", 500);
  }

  const paymentIds = (payments || []).map(p => p.id);
  if (paymentIds.length === 0) return { missing: [] };

  const { data: auditRows, error: auditError } = await supabase
    .from("audit_logs")
    .select("action, entity_id, metadata")
    .eq("entity_type", "payments")
    .in("entity_id", paymentIds);

  if (auditError) {
    const { AppError } = require("../utils/api-response");
    logger.error("AuditService.findMissingAuditRecords", auditError);
    throw new AppError("Failed to scan audit_logs for integrity", 500);
  }

  const byPayment = new Map();
  for (const row of auditRows || []) {
    if (!byPayment.has(row.entity_id)) byPayment.set(row.entity_id, []);
    byPayment.get(row.entity_id).push(row);
  }

  const missing = [];
  for (const p of payments) {
    const rows = byPayment.get(p.id) || [];
    const hasSubmitDirect = rows.some(
      r => r.action === ACTIONS.PAYMENT_SUBMIT && r.metadata?.direct === true
    );
    const hasAction = a => rows.some(r => r.action === a);

    let expected;
    if (p.status === "APPROVED") {
      expected = hasSubmitDirect ? [] : ["PAYMENT_APPROVE"];
    } else if (p.status === "REJECTED") {
      expected = ["PAYMENT_REJECT"];
    } else if (p.status === "REVERSED") {
      expected = ["PAYMENT_APPROVE", "PAYMENT_REVERSE"];
      if (hasSubmitDirect) expected = ["PAYMENT_REVERSE"];
    } else {
      expected = ["PAYMENT_SUBMIT"];
    }

    const missingActions = expected.filter(a => !hasAction(a));
    if (missingActions.length > 0) {
      missing.push({
        payment_id:   p.id,
        status:       p.status,
        expected_actions: missingActions,
        found_actions:    rows.map(r => r.action),
      });
    }
  }

  return { missing };
}

module.exports = { logAction, getAuditLogs, findMissingAuditRecords, ACTIONS };

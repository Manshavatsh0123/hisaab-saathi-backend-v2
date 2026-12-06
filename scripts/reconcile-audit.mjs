/**
 * reconcile-audit.mjs
 *
 * Backfills missing audit_logs rows for financial payments.
 * Run after deploying the audit fix to cover payments that happened
 * before the fix was in place.
 *
 * DRY RUN by default.  Pass --apply to write rows.
 *
 * Usage:
 *   node scripts/reconcile-audit.mjs            # dry-run
 *   node scripts/reconcile-audit.mjs --apply    # write backfill rows
 *
 * Safety:
 *   - Never modifies the payments table or any financial record.
 *   - Only inserts into audit_logs.
 *   - Skips a row if the expected audit action already exists.
 *   - Each row carries metadata.reconciled = true so it is
 *     distinguishable from rows written at operation time.
 */

import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = Object.fromEntries(
  readFileSync(path.join(__dirname, "../.env"), "utf8")
    .split("\n")
    .filter(l => l.includes("=") && !l.startsWith("#"))
    .map(l => { const i = l.indexOf("="); return [l.slice(0,i).trim(), l.slice(i+1).trim()]; })
);

const { createClient } = await import("@supabase/supabase-js");
const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);

const APPLY = process.argv.includes("--apply");
const LIMIT = 500;

console.log(`\nAudit Reconcile  [${APPLY ? "APPLY" : "DRY RUN"}]\n${"─".repeat(50)}`);

// 1. Fetch payments.
const { data: payments, error: pErr } = await sb
  .from("payments")
  .select("id, status, created_by, approved_by, amount, created_at")
  .order("created_at", { ascending: true })
  .limit(LIMIT);

if (pErr) { console.error("Failed to fetch payments:", pErr.message); process.exit(1); }
console.log(`Scanned ${payments.length} payments.`);

// 2. Fetch existing audit rows for those payments.
const paymentIds = payments.map(p => p.id);
const { data: auditRows, error: aErr } = await sb
  .from("audit_logs")
  .select("action, entity_id, metadata")
  .eq("entity_type", "payments")
  .in("entity_id", paymentIds);

if (aErr) { console.error("Failed to fetch audit_logs:", aErr.message); process.exit(1); }

const existing = new Map();        // entity_id -> Set(actions)
const directSubmit = new Set();    // entity_ids created as admin-direct APPROVED
for (const r of auditRows) {
  if (!existing.has(r.entity_id)) existing.set(r.entity_id, new Set());
  existing.get(r.entity_id).add(r.action);
  if (r.action === "PAYMENT_SUBMIT" && r.metadata?.direct === true) {
    directSubmit.add(r.entity_id);
  }
}

// 3. Determine what needs backfilling.
const ACTION_MAP = {
  PENDING:  ["PAYMENT_SUBMIT"],
  APPROVED: ["PAYMENT_APPROVE"],
  REJECTED: ["PAYMENT_REJECT"],
  REVERSED: ["PAYMENT_APPROVE", "PAYMENT_REVERSE"],
};

const rawRows = [];  // { action, payment, actorId }
let already = 0;

for (const p of payments) {
  // Admin direct-collection payments (status=APPROVED, direct PAYMENT_SUBMIT audit row)
  // are fully audited already. Skip PAYMENT_APPROVE for them.
  if (p.status === "APPROVED" && directSubmit.has(p.id)) continue;
  if (p.status === "REVERSED" && directSubmit.has(p.id)) {
    // only need PAYMENT_REVERSE, not PAYMENT_APPROVE
    const done = existing.get(p.id) || new Set();
    if (!done.has("PAYMENT_REVERSE")) rawRows.push({ action: "PAYMENT_REVERSE", payment: p, actorId: p.approved_by || null });
    continue;
  }

  const expected = ACTION_MAP[p.status] || [];
  const done = existing.get(p.id) || new Set();
  for (const action of expected) {
    if (done.has(action)) { already++; continue; }
    const actorId = ["PAYMENT_APPROVE","PAYMENT_REVERSE"].includes(action)
      ? (p.approved_by || null)
      : (p.created_by  || null);
    rawRows.push({ action, payment: p, actorId });
  }
}

// 4. Look up actor roles from profiles.
const actorIds = [...new Set(rawRows.map(r => r.actorId).filter(Boolean))];
const roleById = new Map();
if (actorIds.length > 0) {
  const { data: profiles } = await sb.from("profiles").select("id, role").in("id", actorIds);
  for (const pr of profiles || []) roleById.set(pr.id, pr.role);
}

// 5. Build final insert rows.
const toInsert = rawRows.map(({ action, payment, actorId }) => ({
  actor_id:    actorId,
  actor_role:  roleById.get(actorId) || null,
  action,
  entity_type: "payments",
  entity_id:   payment.id,
  metadata: {
    reconciled:  true,
    payment_status_at_reconcile: payment.status,
    amount: payment.amount,
    note: "Backfilled by reconcile-audit.mjs — payment predates audit fix",
  },
  created_at: payment.created_at,
}));

console.log(`\n  Already covered : ${already} actions`);
console.log(`  To backfill     : ${toInsert.length} rows`);

if (toInsert.length === 0) {
  console.log("\nNothing to do. Audit log is already complete.\n");
  process.exit(0);
}

for (const row of toInsert) {
  console.log(`  [${APPLY ? "INSERT" : "DRY"}] ${row.action} → payment ${row.entity_id}  (actor_role: ${row.actor_role || "unknown"})`);
}

if (!APPLY) {
  console.log(`\nDry run complete. Run with --apply to write ${toInsert.length} row(s).\n`);
  process.exit(0);
}

// 6. Apply in batches of 100.
const BATCH = 100;
let inserted = 0, failed = 0;
for (let i = 0; i < toInsert.length; i += BATCH) {
  const { error: insErr } = await sb.from("audit_logs").insert(toInsert.slice(i, i + BATCH));
  if (insErr) {
    console.error(`  Batch ${Math.floor(i/BATCH)+1} failed:`, insErr.message);
    failed += Math.min(BATCH, toInsert.length - i);
  } else {
    inserted += Math.min(BATCH, toInsert.length - i);
  }
}

console.log(`\nDone.  Inserted: ${inserted}  Failed: ${failed}\n`);
process.exit(failed > 0 ? 1 : 0);

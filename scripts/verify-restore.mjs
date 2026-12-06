/**
 * verify-restore.mjs — post-restore integrity verification
 *
 * Run this against a RESTORED staging project to confirm the restore worked.
 * Compares row counts and checksums between the backup manifest and the live DB.
 *
 * Usage:
 *   SUPABASE_URL=<staging-url> SUPABASE_SECRET_KEY=<staging-key> node scripts/verify-restore.mjs backups/2026-11-25/manifest.json
 *
 * Exits 1 on any mismatch.
 */

import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";
import { createHash } from "crypto";

const SUPABASE_URL       = process.env.SUPABASE_URL;
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY;

if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
  console.error("[verify] Set SUPABASE_URL and SUPABASE_SECRET_KEY env vars (point at the STAGING project)");
  process.exit(1);
}

const manifestPath = process.argv[2];
if (!manifestPath) {
  console.error("[verify] Usage: node scripts/verify-restore.mjs <path/to/manifest.json>");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

function sha256(str) {
  return createHash("sha256").update(str).digest("hex");
}

async function fetchAll(table) {
  const rows = [];
  let from   = 0;
  while (true) {
    const { data, error } = await supabase
      .from(table)
      .select("*")
      .order("created_at", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < 1000) break;
    from += 1000;
  }
  return rows;
}

// ── Financial consistency check ──────────────────────────────────────────────

async function checkFinancialConsistency() {
  const { data: payments, error } = await supabase
    .from("payments")
    .select("id, customer_id, account_id, amount, status, created_by");
  if (error) throw new Error("payments: " + error.message);

  const issues = [];

  // 1. No orphan customers
  const { data: customers } = await supabase.from("customers").select("id");
  const customerIds = new Set((customers || []).map((c) => c.id));
  const orphanC = payments.filter((p) => !customerIds.has(p.customer_id));
  if (orphanC.length) issues.push(`${orphanC.length} payments reference missing customers`);

  // 2. No orphan accounts
  const { data: accounts } = await supabase.from("customer_accounts").select("id, customer_id");
  const accountMap = new Map((accounts || []).map((a) => [a.id, a.customer_id]));
  const cross = payments.filter((p) => accountMap.get(p.account_id) !== p.customer_id);
  if (cross.length) issues.push(`${cross.length} payments have account/customer mismatch`);

  // 3. All statuses valid
  const badStatus = payments.filter((p) => !["PENDING","APPROVED","REJECTED","REVERSED"].includes(p.status));
  if (badStatus.length) issues.push(`${badStatus.length} payments have invalid status`);

  // 4. created_by never null
  const noCreator = payments.filter((p) => !p.created_by);
  if (noCreator.length) issues.push(`${noCreator.length} payments missing created_by`);

  return issues;
}

// ── RPC availability check ───────────────────────────────────────────────────

async function checkRPCs() {
  const issues = [];

  // Each entry: [fn_name, minimal_valid_params]
  // We call with an all-zero UUID so the RPC runs and returns a domain error
  // ("Invalid user", "Payment not found") — that proves it EXISTS.
  // A "function does not exist" error means it was not restored.
  const checks = [
    ["submit_payment",  { p_customer_id: "00000000-0000-0000-0000-000000000000", p_account_id: "00000000-0000-0000-0000-000000000000", p_amount: 1, p_payment_date: "2026-01-01", p_created_by: "00000000-0000-0000-0000-000000000000" }],
    ["approve_payment", { p_payment_id:  "00000000-0000-0000-0000-000000000000", p_approved_by: "00000000-0000-0000-0000-000000000000" }],
    ["reject_payment",  { p_payment_id:  "00000000-0000-0000-0000-000000000000", p_rejected_by: "00000000-0000-0000-0000-000000000000", p_rejection_reason: "test" }],
    ["reverse_payment", { p_payment_id:  "00000000-0000-0000-0000-000000000000", p_reversed_by: "00000000-0000-0000-0000-000000000000", p_reversal_reason: "test" }],
  ];

  for (const [fn, params] of checks) {
    const { error } = await Promise.resolve(supabase.rpc(fn, params));
    // "function does not exist" or "Could not find the function" = missing
    // "Invalid user" / "Payment not found" = EXISTS (domain-level rejection)
    const missing = error && /function .* does not exist|Could not find the function/i.test(error.message);
    if (missing) {
      issues.push(`RPC ${fn} MISSING after restore`);
    }
  }
  return issues;
}

// ── Main ─────────────────────────────────────────────────────────────────────

let pass = 0, fail = 0;

console.log(`[verify] Target: ${SUPABASE_URL}`);
console.log(`[verify] Manifest: ${manifest.date}\n`);

for (const [table, expected] of Object.entries(manifest.tables)) {
  const rows       = await fetchAll(table);
  const checksum   = sha256(JSON.stringify(rows));
  const rowsMatch  = rows.length === expected.rows;
  const ckMatch    = checksum === expected.checksum;

  if (rowsMatch && ckMatch) {
    pass++;
    console.log(`  ✅ ${table.padEnd(22)} ${rows.length} rows   checksum match`);
  } else {
    fail++;
    console.log(`  ❌ ${table.padEnd(22)} rows ${rows.length}/${expected.rows}   ck ${rowsMatch ? "match" : "DIFFER"}`);
  }
}

console.log();
const finIssues = await checkFinancialConsistency();
if (finIssues.length === 0) {
  pass++;
  console.log("  ✅ Financial consistency (FKs, statuses, ownership)");
} else {
  fail++;
  for (const i of finIssues) console.log("  ❌ " + i);
}

const rpcIssues = await checkRPCs();
if (rpcIssues.length === 0) {
  pass++;
  console.log("  ✅ All 4 payment RPCs present");
} else {
  fail++;
  for (const i of rpcIssues) console.log("  ❌ " + i);
}

console.log(`\n[verify] PASS=${pass}  FAIL=${fail}`);
process.exit(fail > 0 ? 1 : 0);

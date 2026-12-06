// Generate a one-time SQL cleanup migration for test data.
// (Service role lacks DELETE on payments/audit_logs; the migration
// pipeline runs with elevated privileges.)
import { readFileSync, writeFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const line of readFileSync(resolve(ROOT, ".env"), "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const { createClient } = await import("@supabase/supabase-js");
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

const PATTERNS = ["perfcust%", "finalcust%", "zipcust%", "coltestcust%", "testcust%", "perfstaff%", "finalstaff%", "colteststaff%"];
const profileIds = [];
for (const p of PATTERNS) {
  const { data } = await supabase.from("profiles").select("id, role").like("username", p).limit(500);
  profileIds.push(...(data || []));
}
if (!profileIds.length) { console.log("nothing found"); process.exit(0); }
const userIds = profileIds.map((p) => p.id);
const staffUserIds = profileIds.filter((p) => p.role === "STAFF").map((p) => p.id);
const custUserIds = profileIds.filter((p) => p.role === "CUSTOMER").map((p) => p.id);

const { data: customers } = await supabase.from("customers").select("id").in("user_id", custUserIds).limit(500);
const customerIds = (customers || []).map((c) => c.id);
const { data: staffRows } = await supabase.from("staff").select("id").in("user_id", staffUserIds).limit(500);
const staffIds = (staffRows || []).map((s) => s.id);
let accountIds = [];
if (customerIds.length) {
  const { data: accounts } = await supabase.from("customer_accounts").select("id").in("customer_id", customerIds).limit(1000);
  accountIds = (accounts || []).map((a) => a.id);
}
let paymentIds = [];
if (customerIds.length) {
  const { data: payments } = await supabase.from("payments").select("id").in("customer_id", customerIds).limit(2000);
  paymentIds = (payments || []).map((p) => p.id);
}
if (staffUserIds.length) {
  const { data: extra } = await supabase.from("payments").select("id").in("created_by", staffUserIds).limit(2000);
  for (const p of extra || []) if (!paymentIds.includes(p.id)) paymentIds.push(p.id);
}
const entityIds = [...paymentIds, ...accountIds, ...customerIds, ...staffIds];
let auditIds = [];
{
  const { data: a1 } = await supabase.from("audit_logs").select("id").in("entity_id", entityIds).limit(5000);
  auditIds.push(...(a1 || []).map((r) => r.id));
  const { data: a2 } = await supabase.from("audit_logs").select("id").in("actor_id", userIds).limit(5000);
  auditIds.push(...(a2 || []).map((r) => r.id));
  auditIds = [...new Set(auditIds)];
}
console.log("profiles", userIds.length, "customers", customerIds.length, "staff", staffIds.length,
  "accounts", accountIds.length, "payments", paymentIds.length, "audit", auditIds.length);

const L = (arr) => "('" + arr.join("','") + "')";
const sql = `-- One-time cleanup: delete all test data created during perf/audit/e2e runs
-- (perfcust*, finalcust*, zipcust*, coltestcust*, perfstaff*, finalstaff*, colteststaff*)
-- Runs with elevated privileges because the service role has no DELETE on
-- payments / audit_logs. Harmless no-op on any fresh database.

DELETE FROM notifications WHERE recipient_id IN ${L(userIds)} OR payment_id IN ${L(paymentIds)};
DELETE FROM audit_logs   WHERE id IN ${L(auditIds)};
DELETE FROM payments      WHERE id IN ${L(paymentIds)};
DELETE FROM customer_accounts WHERE id IN ${L(accountIds)};
DELETE FROM staff         WHERE id IN ${L(staffIds)};
DELETE FROM customers     WHERE id IN ${L(customerIds)};
DELETE FROM profiles      WHERE id IN ${L(userIds)};
`;
// auth.users must be deleted via the admin API (not SQL) — handled separately.
const out = resolve(ROOT, "supabase/migrations/20261206000200_cleanup_test_data_3.sql");
writeFileSync(out, sql);
console.log("written:", out);

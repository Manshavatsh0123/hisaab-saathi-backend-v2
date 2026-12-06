// Delete all test data created during perf/audit/e2e runs:
// usernames matching perfcust*, finalcust*, zipcust*, coltestcust*,
// perfstaff*, finalstaff*, colteststaff*  (+ their payments, accounts,
// notifications, audit rows, staff rows, profiles and auth users).
// READ-ONLY first with --dry-run; --apply to delete.
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const line of readFileSync(resolve(ROOT, ".env"), "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const APPLY = process.argv.includes("--apply");
const { createClient } = await import("@supabase/supabase-js");
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

const PATTERNS = ["perfcust%", "finalcust%", "zipcust%", "coltestcust%", "perfstaff%", "finalstaff%", "colteststaff%"];

// 1. Collect test profiles
const profileIds = [];
for (const p of PATTERNS) {
  const { data, error } = await supabase.from("profiles").select("id, username, role").like("username", p).limit(500);
  if (error) throw new Error("profile lookup: " + error.message);
  profileIds.push(...(data || []));
}
console.log("test profiles:", profileIds.length);
for (const p of profileIds) console.log("  ", p.role, p.username, p.id);
const userIds = profileIds.map((p) => p.id);
const staffUserIds = profileIds.filter((p) => p.role === "STAFF").map((p) => p.id);
const custUserIds = profileIds.filter((p) => p.role === "CUSTOMER").map((p) => p.id);

if (userIds.length === 0) { console.log("nothing to clean"); process.exit(0); }

// 2. Customers rows for these users
const { data: customers, error: ce } = await supabase.from("customers").select("id, user_id, customer_code").in("user_id", custUserIds).limit(500);
if (ce) throw new Error("customer lookup: " + ce.message);
const customerIds = (customers || []).map((c) => c.id);
console.log("customers:", customerIds.length);

// 3. Staff rows
const { data: staffRows, error: se } = await supabase.from("staff").select("id, user_id, staff_code").in("user_id", staffUserIds).limit(500);
if (se) throw new Error("staff lookup: " + se.message);
const staffIds = (staffRows || []).map((s) => s.id);
console.log("staff:", staffIds.length);

// 4. Accounts
let accountIds = [];
if (customerIds.length) {
  const { data: accounts, error: ae } = await supabase.from("customer_accounts").select("id, customer_id, account_number").in("customer_id", customerIds).limit(1000);
  if (ae) throw new Error("account lookup: " + ae.message);
  accountIds = (accounts || []).map((a) => a.id);
}
console.log("accounts:", accountIds.length);

// 5. Payments (by customer, or created_by test staff/admin on these accounts)
let paymentIds = [];
if (customerIds.length) {
  const { data: payments, error: pe } = await supabase.from("payments").select("id, customer_id, account_id").in("customer_id", customerIds).limit(2000);
  if (pe) throw new Error("payment lookup: " + pe.message);
  paymentIds = (payments || []).map((p) => p.id);
}
// payments submitted by test staff on OTHER customers (shouldn't exist, but check)
if (staffUserIds.length) {
  const { data: extra, error: ee } = await supabase.from("payments").select("id").in("created_by", staffUserIds).limit(2000);
  if (ee) throw new Error("payment lookup2: " + ee.message);
  for (const p of extra || []) if (!paymentIds.includes(p.id)) paymentIds.push(p.id);
}
console.log("payments:", paymentIds.length);

// 6. Notifications for these users or payments
let notifCount = 0;
{
  const ors = [];
  if (userIds.length) ors.push(`recipient_id.in.(${userIds.join(",")})`);
  if (paymentIds.length) ors.push(`payment_id.in.(${paymentIds.join(",")})`);
  if (ors.length) {
    const { count, error } = await supabase.from("notifications").select("id", { count: "exact", head: true }).or(ors.join(","));
    if (error) throw new Error("notif count: " + error.message);
    notifCount = count || 0;
  }
}
console.log("notifications:", notifCount);

// 7. Audit rows referencing these entities or actors
let auditIds = [];
const entityIds = [...paymentIds, ...accountIds, ...customerIds, ...staffIds];
{
  const { data: a1 } = await supabase.from("audit_logs").select("id").in("entity_id", entityIds).limit(5000);
  auditIds.push(...(a1 || []).map((r) => r.id));
  const { data: a2 } = await supabase.from("audit_logs").select("id").in("actor_id", userIds).limit(5000);
  auditIds.push(...(a2 || []).map((r) => r.id));
  auditIds = [...new Set(auditIds)];
}
console.log("audit rows:", auditIds.length);

if (!APPLY) { console.log("\nDRY RUN — pass --apply to delete everything above."); process.exit(0); }

// ── Delete in FK-safe order ──
async function del(table, column, ids, label) {
  if (!ids.length) return console.log(label + ": none");
  const { error } = await supabase.from(table).delete().in(column, ids);
  if (error) throw new Error(label + ": " + error.message);
  console.log(label + ": deleted", ids.length);
}

// notifications: delete by recipient and by payment in two calls
{
  if (userIds.length) {
    const { error } = await supabase.from("notifications").delete().in("recipient_id", userIds);
    if (error) throw new Error("notifications by recipient: " + error.message);
  }
  if (paymentIds.length) {
    const { error } = await supabase.from("notifications").delete().in("payment_id", paymentIds);
    if (error) throw new Error("notifications by payment: " + error.message);
  }
  console.log("notifications: deleted");
}
// audit_logs is append-only by design (service role has no DELETE) —
// rows referencing deleted test entities are left as historical records.
try {
  if (auditIds.length) {
    const { error } = await supabase.from("audit_logs").delete().in("id", auditIds);
    if (error) console.log("audit_logs: left in place (append-only):", error.message);
    else console.log("audit_logs: deleted", auditIds.length);
  }
} catch (e) {
  console.log("audit_logs: left in place (append-only):", e.message);
}
await del("payments", "id", paymentIds, "payments");
await del("customer_accounts", "id", accountIds, "customer_accounts");
await del("staff", "id", staffIds, "staff");
await del("customers", "id", customerIds, "customers");
await del("profiles", "id", userIds, "profiles");

// auth users
for (const uid of userIds) {
  const { error } = await supabase.auth.admin.deleteUser(uid);
  if (error) console.log("auth delete failed for", uid, error.message);
  else console.log("auth user deleted:", uid);
}

console.log("\nCleanup complete.");

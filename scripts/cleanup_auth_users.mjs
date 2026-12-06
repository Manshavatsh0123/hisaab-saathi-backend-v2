// Delete auth.users for the cleaned test profiles, then verify tables are clean.
import { readFileSync } from "fs";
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
const found = [];
for (const p of PATTERNS) {
  const { data } = await supabase.from("profiles").select("id, username").like("username", p).limit(500);
  found.push(...(data || []));
}
console.log("remaining test profiles:", found.length);
for (const p of found) {
  const { error } = await supabase.auth.admin.deleteUser(p.id);
  console.log("auth delete", p.username, error ? "FAILED: " + error.message : "ok");
  const { error: pe } = await supabase.from("profiles").delete().eq("id", p.id);
  if (pe) console.log("  profile delete failed:", pe.message);
}

// verify each table
for (const [table, col] of [["payments", "id"], ["customer_accounts", "id"], ["customers", "id"], ["staff", "id"]]) {
  const { count } = await supabase.from(table).select("id", { count: "exact", head: true });
  console.log(table, "rows now:", count);
}
const { count: pc } = await supabase.from("profiles").select("id", { count: "exact", head: true });
console.log("profiles rows now:", pc);

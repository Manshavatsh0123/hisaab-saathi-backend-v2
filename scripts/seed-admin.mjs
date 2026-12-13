/**
 * seed-admin.mjs
 *
 * Creates (or updates) the HisaabSaathi admin user.
 *
 * Required .env variables  (same names the test suite uses):
 *   TEST_ADMIN_EMAIL     – the admin's login email
 *   TEST_ADMIN_PASSWORD  – min 12 chars, mixed case, digit, symbol
 *   SUPABASE_URL         – your Supabase project URL
 *   SUPABASE_SECRET_KEY  – service-role key (never the anon key)
 *
 * Usage:
 *   node scripts/seed-admin.mjs
 *
 * What it does:
 *   1. Creates the Supabase Auth user (email_confirm: true).
 *      If the user already exists, updates the password instead.
 *   2. Upserts the profiles row  { role: 'ADMIN', status: 'ACTIVE' }.
 *      username and full_name are nullable — derived from the email
 *      only as a convenience display value, never required for login.
 *   3. Logs only the email address.  The password is never logged.
 *
 * Safety:
 *   If the script detects a production Supabase project URL it
 *   requires you to pass --confirm-prod on the command line.
 */

import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";

// ── load .env ──────────────────────────────────────────────────────────────
const __dir  = dirname(fileURLToPath(import.meta.url));
const envPath = resolve(__dir, "../.env");

try {
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const key = t.slice(0, eq).trim();
    const val = t.slice(eq + 1).trim();
    if (!process.env[key]) process.env[key] = val;
  }
} catch {
  // .env may not exist in CI — environment variables take precedence anyway
}

// ── read required env vars ─────────────────────────────────────────────────
const ADMIN_EMAIL    = process.env.TEST_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD;
const SUPABASE_URL   = process.env.SUPABASE_URL;
const SECRET_KEY     = process.env.SUPABASE_SECRET_KEY;

const errors = [];
if (!ADMIN_EMAIL)    errors.push("TEST_ADMIN_EMAIL is not set");
if (!ADMIN_PASSWORD) errors.push("TEST_ADMIN_PASSWORD is not set");
if (!SUPABASE_URL)   errors.push("SUPABASE_URL is not set");
if (!SECRET_KEY)     errors.push("SUPABASE_SECRET_KEY is not set");

if (errors.length) {
  console.error("\n❌  Missing required environment variables:");
  errors.forEach(e => console.error(`   • ${e}`));
  console.error("\nAdd them to .env and re-run.\n");
  process.exit(1);
}

// ── password validation ────────────────────────────────────────────────────
function validatePassword(pw) {
  const issues = [];
  if (pw.length < 12)             issues.push("at least 12 characters");
  if (!/[a-z]/.test(pw))          issues.push("a lowercase letter");
  if (!/[A-Z]/.test(pw))          issues.push("an uppercase letter");
  if (!/[0-9]/.test(pw))          issues.push("a digit");
  if (!/[^a-zA-Z0-9]/.test(pw))   issues.push("a symbol (e.g. @ # $ %)");
  return issues;
}

const pwIssues = validatePassword(ADMIN_PASSWORD);
if (pwIssues.length) {
  console.error("\n❌  TEST_ADMIN_PASSWORD does not meet requirements:");
  pwIssues.forEach(i => console.error(`   • ${i}`));
  console.error();
  process.exit(1);
}

// ── production safety guard ────────────────────────────────────────────────
// Supabase production project refs appear in the URL as a 20-char alphanum slug.
// We treat any URL that is NOT localhost / 127.0.0.1 as "possibly production".
const isLocal       = /localhost|127\.0\.0\.1/.test(SUPABASE_URL);
const confirmFlag   = process.argv.includes("--confirm-prod");

if (!isLocal && !confirmFlag) {
  console.error("\n⚠️   The SUPABASE_URL does not look like a local instance.");
  console.error("    This may be a production project.");
  console.error("    If you are sure, re-run with:  --confirm-prod\n");
  process.exit(1);
}

// ── derive a display username from the email (nullable column, login does not use it) ─
// e.g. admin@example.com -> "admin"
const derivedUsername = ADMIN_EMAIL.split("@")[0].toLowerCase().replace(/[^a-z0-9._-]/g, "_");

// ── supabase admin client ──────────────────────────────────────────────────
const supabase = createClient(SUPABASE_URL, SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// ── main ───────────────────────────────────────────────────────────────────
async function seedAdmin() {
  console.log("\n🌱  HisaabSaathi — Admin Seed");
  console.log("─────────────────────────────");
  console.log(`  Email : ${ADMIN_EMAIL}`);
  console.log("─────────────────────────────\n");

  // ── Step 1: check whether the auth user already exists ──────────────────
  let userId;

  const { data: listData, error: listError } =
    await supabase.auth.admin.listUsers({ perPage: 1000 });

  if (listError) {
    console.error("❌  Could not query auth users:", listError.message);
    process.exit(1);
  }

  const existing = listData?.users?.find(
    u => u.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase()
  );

  if (existing) {
    // ── idempotent: update the password ───────────────────────────────────
    console.log("ℹ️   Auth user already exists — updating password...");
    const { error: updateError } = await supabase.auth.admin.updateUserById(
      existing.id,
      { password: ADMIN_PASSWORD, email_confirm: true }
    );
    if (updateError) {
      console.error("❌  Failed to update password:", updateError.message);
      process.exit(1);
    }
    userId = existing.id;
    console.log("✅  Password updated\n");
  } else {
    // ── create new auth user ──────────────────────────────────────────────
    console.log("1️⃣   Creating Supabase Auth user...");
    const { data: authData, error: authError } =
      await supabase.auth.admin.createUser({
        email:          ADMIN_EMAIL,
        password:       ADMIN_PASSWORD,
        email_confirm:  true,
      });

    if (authError) {
      console.error("❌  Failed to create auth user:", authError.message);
      process.exit(1);
    }
    userId = authData.user.id;
    console.log(`✅  Auth user created  (id: ${userId})\n`);
  }

  // ── Step 2: upsert profiles row ──────────────────────────────────────────
  // username and full_name are nullable — the login flow never checks them.
  // We set them to a sensible derived value purely for display purposes.
  console.log("2️⃣   Upserting profiles row...");
  const { error: profileError } = await supabase
    .from("profiles")
    .upsert(
      {
        id:        userId,
        role:      "ADMIN",
        status:    "ACTIVE",
        username:  derivedUsername,
        full_name: null,          // nullable — not needed for login
      },
      { onConflict: "id" }
    );

  if (profileError) {
    console.error("❌  Profile upsert failed:", profileError.message);
    // If this is a fresh user, roll back the auth user to avoid orphans
    if (!existing) {
      console.log("🧹  Rolling back auth user...");
      await supabase.auth.admin.deleteUser(userId);
      console.log("    Auth user deleted.");
    }
    process.exit(1);
  }
  console.log("✅  Profile row upserted\n");

  // ── Step 3: verify ───────────────────────────────────────────────────────
  console.log("3️⃣   Verifying...");
  const { data: profile, error: verifyError } = await supabase
    .from("profiles")
    .select("id, role, status, username")
    .eq("id", userId)
    .single();

  if (verifyError || !profile) {
    console.warn("⚠️   User created but verification query failed:", verifyError?.message);
  } else {
    console.log("✅  Verified:");
    console.log(`    id       : ${profile.id}`);
    console.log(`    role     : ${profile.role}`);
    console.log(`    status   : ${profile.status}`);
    console.log(`    username : ${profile.username}`);
  }

  console.log("\n🎉  Admin ready!");
  console.log("\nTest login (curl):");
  console.log(
    `  curl -s -X POST http://localhost:5000/api/auth/login \\\n` +
    `    -H 'Content-Type: application/json' \\\n` +
    `    -d '{"email":"${ADMIN_EMAIL}","password":"<your-password>"}' | node -e "process.stdin||(0),require('fs').createReadStream('/dev/stdin').pipe(process.stdout)"\n`
  );
  console.log("Or in Postman:");
  console.log(`  POST http://localhost:5000/api/auth/login`);
  console.log(`  Body: { "email": "${ADMIN_EMAIL}", "password": "..." }\n`);
}

seedAdmin().catch(err => {
  console.error("Unexpected error:", err);
  process.exit(1);
});

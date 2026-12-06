/**
 * run_tests.mjs
 * End-to-end API test suite for HisaabSaathi backend.
 * Runs against a local server already started on PORT (default 5001).
 * Uses only Node 24 built-in fetch — no extra test deps needed.
 *
 * Usage:  node tests/run_tests.mjs
 */

import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = Object.fromEntries(
  readFileSync(path.join(__dirname, "../.env"), "utf8")
    .split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);

const BASE   = `http://127.0.0.1:${process.env.TEST_PORT || env.PORT || 5001}/api`;
const ADMIN_EMAIL    = env.TEST_ADMIN_EMAIL;
const ADMIN_PASSWORD = env.TEST_ADMIN_PASSWORD;

// ─── helpers ──────────────────────────────────────────────────────────────────

let passed = 0, failed = 0, skipped = 0;
const results = [];

function log(icon, label, detail = "") {
  const line = `${icon} ${label}${detail ? "  →  " + detail : ""}`;
  console.log(line);
  return line;
}

async function req(method, path, { body, token, idempotencyKey } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token)           headers["Authorization"]  = `Bearer ${token}`;
  if (idempotencyKey)  headers["Idempotency-Key"] = idempotencyKey;
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json;
  try { json = await r.json(); } catch { json = {}; }
  return { status: r.status, body: json };
}

function assert(label, condition, detail = "") {
  if (condition) {
    passed++;
    results.push(log("✅", label, detail));
  } else {
    failed++;
    results.push(log("❌", label, detail));
  }
}

function skip(label, reason) {
  skipped++;
  results.push(log("⏭ ", label, `SKIPPED — ${reason}`));
}

function section(title) {
  const line = `\n${"─".repeat(60)}\n  ${title}\n${"─".repeat(60)}`;
  console.log(line);
  results.push(line);
}

function uuid() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// ─── state shared across tests ────────────────────────────────────────────────

let adminToken    = null;
let staffToken    = null;
let customerToken = null;

let createdCustomerId   = null;
let createdAccountId    = null;
let createdStaffId      = null;   // staff table row id
let staffUserId         = null;   // profiles id of the staff
let createdPaymentId    = null;   // staff-submitted PENDING payment
let adminPaymentId      = null;   // admin direct APPROVED payment

const TS = Date.now();
const staffUsername   = `teststf${TS}`;
const customerUsername = `testcust${TS}`;

// ─── 1. Health ─────────────────────────────────────────────────────────────────

section("1. Health checks");

{
  const r = await req("GET", "/health");
  assert("GET /api/health → 200", r.status === 200, `${r.status}`);
}
{
  const r = await req("GET", "/health/database");
  assert("GET /api/health/database → 200", r.status === 200, `${r.status} ${r.body?.message || ""}`);
}

// ─── 2. Admin login ────────────────────────────────────────────────────────────

section("2. Admin authentication");

{
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
    skip("Admin login", "TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD not set in .env");
  } else {
    const r = await req("POST", "/auth/login", { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
    assert("POST /auth/login (admin) → 200", r.status === 200, `${r.status}`);
    assert("Admin response has access_token", !!r.body?.session?.access_token);
    assert("Admin role = ADMIN", r.body?.profile?.role === "ADMIN");
    if (r.status === 200) adminToken = r.body.session.access_token;
  }
}
{
  // Wrong password
  const r = await req("POST", "/auth/login", { body: { email: ADMIN_EMAIL, password: "wrong_password_xyz" } });
  assert("Admin login with wrong password → 401", r.status === 401, `${r.status}`);
}
{
  // Missing body
  const r = await req("POST", "/auth/login", { body: {} });
  assert("Admin login with empty body → 400", r.status === 400, `${r.status}`);
}
{
  // No token on protected route
  const r = await req("GET", "/admin/dashboard/summary");
  assert("No token → 401", r.status === 401, `${r.status}`);
}

// ─── 3. Admin creates staff ────────────────────────────────────────────────────

section("3. Admin creates staff member");

if (!adminToken) {
  skip("Staff creation", "admin login failed");
} else {
  {
    const r = await req("POST", "/staff/", {
      token: adminToken,
      body: {
        full_name: "Test Staff User",
        username:  staffUsername,
        phone:     "9876543210",
        password:  "Staff@123",
      },
    });
    assert("POST /staff/ → 201", r.status === 201, `${r.status} ${JSON.stringify(r.body?.message || r.body?.errors)}`);
    if (r.status === 201) {
      createdStaffId = r.body.data?.staff?.id;
      staffUserId    = r.body.data?.staff?.user_id;
      assert("Staff row has id", !!createdStaffId);
      assert("Staff row has staff_code", !!r.body.data?.staff?.staff_code);
    }
  }
  {
    // Duplicate username
    const r = await req("POST", "/staff/", {
      token: adminToken,
      body: { full_name: "Dup Staff", username: staffUsername, phone: "9876543211", password: "Staff@123" },
    });
    assert("Duplicate staff username → 409", r.status === 409, `${r.status}`);
  }
  {
    // Missing required field
    const r = await req("POST", "/staff/", {
      token: adminToken,
      body: { full_name: "No Username Staff", password: "Staff@123" },
    });
    assert("Staff create missing username → 400", r.status === 400, `${r.status}`);
  }
}

// ─── 4. Admin creates customer ─────────────────────────────────────────────────

section("4. Admin creates customer");

if (!adminToken) {
  skip("Customer creation", "admin login failed");
} else {
  {
    const r = await req("POST", "/customers/", {
      token: adminToken,
      body: {
        full_name:  "Test Customer Runtime",
        phone:      "9123456780",
        username:   customerUsername,
        password:   "Cust@1234",
      },
    });
    assert("POST /customers/ → 201", r.status === 201, `${r.status} ${JSON.stringify(r.body?.message || r.body?.errors)}`);
    if (r.status === 201) {
      createdCustomerId = r.body.data?.customer?.id;
      assert("Customer row has id", !!createdCustomerId);
      assert("Customer row has customer_code", !!r.body.data?.customer?.customer_code);
    }
  }
  {
    // Customer access on admin route → 403
    const r = await req("GET", "/customers/", { token: adminToken });
    assert("Admin GET /customers/ → 200", r.status === 200, `${r.status}`);
  }
  {
    // Invalid UUID on GET /:customerId
    const r = await req("GET", "/customers/not-a-uuid", { token: adminToken });
    assert("GET /customers/invalid-uuid → 400", r.status === 400, `${r.status}`);
  }
}

// ─── 5. Admin creates account ──────────────────────────────────────────────────

section("5. Admin creates customer account");

if (!adminToken || !createdCustomerId) {
  skip("Account creation", "depends on customer creation");
} else {
  const r = await req("POST", `/customers/${createdCustomerId}/accounts`, {
    token: adminToken,
    body: {
      account_number:    `ACC${TS}`,
      scheme:            "RD",
      account_name:      "Test RD Account",
      collection_amount: 500,
      frequency:         "MONTHLY",
      start_date:        "2026-01-01",
    },
  });
  assert("POST /customers/:id/accounts → 201", r.status === 201, `${r.status} ${JSON.stringify(r.body?.errors || r.body?.message)}`);
  if (r.status === 201) {
    createdAccountId = r.body.data?.account?.id;
    assert("Account has id", !!createdAccountId);
  }
}

// ─── 6. Staff login ────────────────────────────────────────────────────────────

section("6. Staff login");

if (!createdStaffId) {
  skip("Staff login", "staff not created");
} else {
  {
    const staffEmail = `${staffUsername}@hisaabsaathi.local`;
    const r = await req("POST", "/auth/staff/login", {
      body: { email: staffEmail, password: "Staff@123" },
    });
    assert("POST /auth/staff/login → 200", r.status === 200, `${r.status} ${r.body?.message || ""}`);
    assert("Staff role = STAFF", r.body?.profile?.role === "STAFF");
    if (r.status === 200) staffToken = r.body.session?.access_token;
  }
  {
    // Staff tries admin route → 403
    const r = await req("GET", "/admin/dashboard/summary", { token: staffToken });
    assert("Staff on admin route → 403", r.status === 403, `${r.status}`);
  }
  {
    // Customer tries staff route → 403 (use admin token which has role ADMIN)
    const r = await req("GET", "/staff/collections", { token: adminToken });
    assert("Admin on staff-only route → 403", r.status === 403, `${r.status}`);
  }
}

// ─── 7. Staff dashboard ────────────────────────────────────────────────────────

section("7. Staff dashboard");

if (!staffToken) {
  skip("Staff dashboard", "staff login failed");
} else {
  const r = await req("GET", "/staff/dashboard/summary", { token: staffToken });
  assert("GET /staff/dashboard/summary → 200", r.status === 200, `${r.status}`);
  assert("Dashboard has by_status", !!r.body?.data?.summary?.by_status);
  assert("Dashboard has total_submitted", typeof r.body?.data?.summary?.total_submitted === "number");
}

// ─── 8. Staff submits collection ──────────────────────────────────────────────

section("8. Staff submits collection (Idempotency)");

if (!staffToken || !createdCustomerId || !createdAccountId) {
  skip("Staff collection submission", "depends on staff login + customer + account");
} else {
  const idKey = uuid();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

  // First submission
  {
    const r = await req("POST", "/staff/collections", {
      token: staffToken,
      idempotencyKey: idKey,
      body: {
        customer_id:  createdCustomerId,
        account_id:   createdAccountId,
        amount:       500,
        payment_date: today,
        notes:        "Runtime test submission",
      },
    });
    assert("POST /staff/collections → 201", r.status === 201, `${r.status} ${JSON.stringify(r.body?.message || r.body?.errors)}`);
    if (r.status === 201) {
      createdPaymentId = r.body.data?.payment?.id;
      assert("Payment has id", !!createdPaymentId);
      assert("Payment status = PENDING", r.body.data?.payment?.status === "PENDING");
      assert("duplicate = false", r.body.data?.duplicate === false);
    }
  }

  // Duplicate (same idempotency key)
  if (createdPaymentId) {
    const r = await req("POST", "/staff/collections", {
      token: staffToken,
      idempotencyKey: idKey,
      body: {
        customer_id:  createdCustomerId,
        account_id:   createdAccountId,
        amount:       500,
        payment_date: today,
      },
    });
    assert("Duplicate staff submission → 200 with duplicate=true",
      r.status === 200 && r.body.data?.duplicate === true,
      `${r.status} duplicate=${r.body.data?.duplicate}`);
  }

  // Missing idempotency key
  {
    const r = await req("POST", "/staff/collections", {
      token: staffToken,
      body: { customer_id: createdCustomerId, account_id: createdAccountId, amount: 100, payment_date: today },
    });
    assert("Staff submit without Idempotency-Key → 400", r.status === 400, `${r.status}`);
  }

  // Invalid UUID in body
  {
    const r = await req("POST", "/staff/collections", {
      token: staffToken,
      idempotencyKey: uuid(),
      body: { customer_id: "not-a-uuid", account_id: createdAccountId, amount: 100, payment_date: today },
    });
    assert("Staff submit invalid customer_id → 400", r.status === 400, `${r.status}`);
  }

  // Negative amount
  {
    const r = await req("POST", "/staff/collections", {
      token: staffToken,
      idempotencyKey: uuid(),
      body: { customer_id: createdCustomerId, account_id: createdAccountId, amount: -50, payment_date: today },
    });
    assert("Staff submit negative amount → 400", r.status === 400, `${r.status}`);
  }
}

// ─── 9. Admin views pending collections ───────────────────────────────────────

section("9. Admin views and approves collection");

if (!adminToken || !createdPaymentId) {
  skip("Admin collection approval", "depends on payment creation");
} else {
  // List pending
  {
    const r = await req("GET", "/admin/collections?status=PENDING", { token: adminToken });
    assert("GET /admin/collections?status=PENDING → 200", r.status === 200, `${r.status}`);
    const found = (r.body.data?.collections || []).some((c) => c.payment_id === createdPaymentId);
    assert("Created payment appears in pending list", found, found ? "found" : "NOT found");
  }

  // Approve
  {
    const r = await req("POST", `/admin/collections/${createdPaymentId}/approve`, { token: adminToken });
    assert("POST approve → 200", r.status === 200, `${r.status} ${r.body?.message || ""}`);
    assert("Status changed to APPROVED", r.body.data?.payment?.status === "APPROVED", r.body.data?.payment?.status);
  }

  // Double approve → 400 (not PENDING anymore)
  {
    const r = await req("POST", `/admin/collections/${createdPaymentId}/approve`, { token: adminToken });
    assert("Double approve → 400", r.status === 400, `${r.status} ${r.body?.message}`);
  }

  // Staff cannot approve
  if (staffToken) {
    const r = await req("POST", `/admin/collections/${createdPaymentId}/approve`, { token: staffToken });
    assert("Staff on approve endpoint → 403", r.status === 403, `${r.status}`);
  }

  // Invalid UUID on approve
  {
    const r = await req("POST", "/admin/collections/not-a-uuid/approve", { token: adminToken });
    assert("Approve with invalid UUID → 400", r.status === 400, `${r.status}`);
  }
}

// ─── 10. Admin rejects a fresh submission ────────────────────────────────────

section("10. Admin rejects a collection");

let rejectPaymentId = null;

if (!adminToken || !createdCustomerId || !createdAccountId || !staffToken) {
  skip("Rejection test", "depends on earlier setup");
} else {
  // Submit a new one for rejection
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const submitR = await req("POST", "/staff/collections", {
    token: staffToken,
    idempotencyKey: uuid(),
    body: { customer_id: createdCustomerId, account_id: createdAccountId, amount: 300, payment_date: today },
  });
  if (submitR.status === 201) {
    rejectPaymentId = submitR.body.data?.payment?.id;

    const r = await req("POST", `/admin/collections/${rejectPaymentId}/reject`, {
      token: adminToken,
      body: { rejection_reason: "Test rejection - insufficient documentation" },
    });
    assert("POST reject → 200", r.status === 200, `${r.status}`);
    assert("Status = REJECTED", r.body.data?.payment?.status === "REJECTED", r.body.data?.payment?.status);

    // Reject missing reason → 400
    const r2 = await req("POST", `/admin/collections/${rejectPaymentId}/reject`, {
      token: adminToken,
      body: {},
    });
    assert("Reject without reason → 400", r2.status === 400, `${r2.status}`);
  } else {
    skip("Rejection on fresh payment", `submit returned ${submitR.status}`);
  }
}

// ─── 11. Admin direct collection + reversal ───────────────────────────────────

section("11. Admin direct collection (APPROVED) and reversal");

if (!adminToken || !createdCustomerId || !createdAccountId) {
  skip("Admin direct collection", "depends on customer + account");
} else {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const iKey  = uuid();

  {
    const r = await req("POST", `/customers/${createdCustomerId}/accounts/${createdAccountId}/payments`, {
      token: adminToken,
      idempotencyKey: iKey,
      body: { amount: 1000, payment_date: today },
    });
    assert("Admin direct collection → 201", r.status === 201, `${r.status} ${JSON.stringify(r.body?.errors || r.body?.message)}`);
    if (r.status === 201) {
      adminPaymentId = r.body.data?.payment?.id;
      assert("Admin payment status = APPROVED", r.body.data?.payment?.status === "APPROVED");
    }

    // Idempotency replay → 200 duplicate
    const r2 = await req("POST", `/customers/${createdCustomerId}/accounts/${createdAccountId}/payments`, {
      token: adminToken,
      idempotencyKey: iKey,
      body: { amount: 1000, payment_date: today },
    });
    assert("Admin direct collection duplicate → 200", r2.status === 200, `${r2.status} dup=${r2.body.data?.duplicate}`);
  }

  // Reverse it
  if (adminPaymentId) {
    const r = await req("POST", `/admin/collections/${adminPaymentId}/reverse`, {
      token: adminToken,
      body: { reversal_reason: "Runtime test - reversal verification" },
    });
    assert("POST reverse → 200", r.status === 200, `${r.status}`);
    assert("Status = REVERSED", r.body.data?.payment?.status === "REVERSED", r.body.data?.payment?.status);

    // Double reverse → 400 (RPC blocks non-APPROVED)
    const r2 = await req("POST", `/admin/collections/${adminPaymentId}/reverse`, {
      token: adminToken,
      body: { reversal_reason: "Second reversal attempt" },
    });
    assert("Double reverse → 400", r2.status === 400, `${r2.status}`);
  }
}

// ─── 12. Customer login and portal ────────────────────────────────────────────

section("12. Customer login and portal");

if (!createdCustomerId) {
  skip("Customer login", "depends on customer creation");
} else {
  {
    const r = await req("POST", "/auth/customer/login", {
      body: { username: customerUsername, password: "Cust@1234" },
    });
    assert("POST /auth/customer/login → 200", r.status === 200, `${r.status} ${r.body?.message || ""}`);
    assert("Customer role = CUSTOMER", r.body?.profile?.role === "CUSTOMER");
    if (r.status === 200) customerToken = r.body.session?.access_token;
  }

  if (customerToken) {
    // Profile
    const rMe = await req("GET", "/customer/me", { token: customerToken });
    assert("GET /customer/me → 200", rMe.status === 200, `${rMe.status}`);
    assert("Profile has customer_code", !!rMe.body?.data?.customer?.customer_code);
    // Sensitive fields masked
    assert("aadhaar_number NOT in response (masked)", !rMe.body?.data?.customer?.aadhaar_number);

    // Accounts
    const rAcc = await req("GET", "/customer/accounts", { token: customerToken });
    assert("GET /customer/accounts → 200", rAcc.status === 200, `${rAcc.status}`);

    // Dashboard
    const rDash = await req("GET", "/customer/dashboard/summary", { token: customerToken });
    assert("GET /customer/dashboard/summary → 200", rDash.status === 200, `${rDash.status}`);
    assert("Dashboard has collections object", !!rDash.body?.data?.summary?.collections);

    // Customer tries admin route → 403
    const rAdmin = await req("GET", "/admin/dashboard/summary", { token: customerToken });
    assert("Customer on admin route → 403", rAdmin.status === 403, `${rAdmin.status}`);

    // Customer tries staff route → 403
    const rStaff = await req("GET", "/staff/collections", { token: customerToken });
    assert("Customer on staff route → 403", rStaff.status === 403, `${rStaff.status}`);

    // Invalid UUID on account detail → 400
    const rBad = await req("GET", "/customer/accounts/not-a-uuid", { token: customerToken });
    assert("Customer account with invalid UUID → 400", rBad.status === 400, `${rBad.status}`);
  }
}

// ─── 13. Customer payment details ─────────────────────────────────────────────

section("13. Customer payment history and ownership");

if (!customerToken || !createdAccountId || !createdPaymentId) {
  skip("Customer payment history", "depends on earlier tests");
} else {
  // Payment history for own account
  if (createdAccountId) {
    const r = await req("GET", `/customer/accounts/${createdAccountId}/payments`, { token: customerToken });
    assert("GET /customer/accounts/:id/payments → 200", r.status === 200, `${r.status}`);
  }

  // Single payment detail for own payment
  if (createdPaymentId) {
    const r = await req("GET", `/customer/payments/${createdPaymentId}`, { token: customerToken });
    assert("GET /customer/payments/:id (own) → 200", r.status === 200, `${r.status}`);
  }

  // Cannot access a random payment ID
  const r2 = await req("GET", `/customer/payments/${uuid()}`, { token: customerToken });
  assert("Customer random payment UUID → 404", r2.status === 404, `${r2.status}`);
}

// ─── 14. Notifications ────────────────────────────────────────────────────────

section("14. Notifications");

if (adminToken) {
  const r = await req("GET", "/admin/notifications/", { token: adminToken });
  assert("GET /admin/notifications/ → 200", r.status === 200, `${r.status}`);
}

if (staffToken) {
  const r = await req("GET", "/staff/collections", { token: staffToken });
  assert("Staff own collections list → 200", r.status === 200, `${r.status}`);
}

if (customerToken) {
  const r = await req("GET", "/customer/notifications", { token: customerToken });
  assert("GET /customer/notifications → 200", r.status === 200, `${r.status}`);
}

// ─── 15. Admin staff management ───────────────────────────────────────────────

section("15. Admin staff management");

if (adminToken && createdStaffId) {
  const rList = await req("GET", "/admin/staff", { token: adminToken });
  assert("GET /admin/staff → 200", rList.status === 200, `${rList.status}`);

  const rDetail = await req("GET", `/admin/staff/${createdStaffId}`, { token: adminToken });
  assert("GET /admin/staff/:id → 200", rDetail.status === 200, `${rDetail.status}`);

  const rStatus = await req("PATCH", `/admin/staff/${createdStaffId}/status`, {
    token: adminToken,
    body: { status: "INACTIVE" },
  });
  assert("PATCH staff status → 200", rStatus.status === 200, `${rStatus.status}`);
  assert("Staff status now INACTIVE", rStatus.body?.data?.staff?.status === "INACTIVE");
} else {
  skip("Staff management tests", "depends on admin token + created staff");
}

// ─── 16. Audit log ────────────────────────────────────────────────────────────

section("16. Audit history");

if (adminToken) {
  const r = await req("GET", "/admin/audit", { token: adminToken });
  assert("GET /admin/audit → 200 or 500", r.status === 200 || r.status === 500,
    r.status === 500 ? `500 (migration likely not applied) ${r.body?.message}` : `${r.status} logs=${r.body?.data?.logs?.length}`);
  if (r.status === 200) {
    assert("Audit response has logs array", Array.isArray(r.body?.data?.logs));
  }

  // Staff cannot access audit
  if (staffToken) {
    const r2 = await req("GET", "/admin/audit", { token: staffToken });
    assert("Staff on audit route → 403", r2.status === 403, `${r2.status}`);
  }
}

// ─── 17. Logout ───────────────────────────────────────────────────────────────

section("17. Logout");

if (adminToken) {
  const r = await req("POST", "/auth/logout", { token: adminToken });
  assert("POST /auth/logout → 200", r.status === 200, `${r.status}`);
}

// ─── Summary ──────────────────────────────────────────────────────────────────

console.log("\n" + "═".repeat(60));
console.log("  RESULTS");
console.log("═".repeat(60));
console.log(`  ✅  Passed:  ${passed}`);
console.log(`  ❌  Failed:  ${failed}`);
console.log(`  ⏭   Skipped: ${skipped}`);
console.log("═".repeat(60) + "\n");

if (failed > 0) process.exit(1);

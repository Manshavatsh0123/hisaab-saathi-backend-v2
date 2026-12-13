/**
 * test_idempotency.mjs
 *
 * Integration tests for the atomic idempotency fix on
 * POST /api/staff/collections.
 *
 * Requirements:
 *   - Backend server running on PORT (default 5001).
 *   - .env must contain TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD,
 *     TEST_STAFF_USERNAME, TEST_STAFF_PASSWORD,
 *     TEST_STAFF2_USERNAME, TEST_STAFF2_PASSWORD  (a second staff account),
 *     TEST_CUSTOMER_ID, TEST_ACCOUNT_ID.
 *   - Run: node tests/test_idempotency.mjs
 *
 * What it proves (T1–T11):
 *   T1  Same key + same payload sequentially → 1 DB row, 2nd is 200 duplicate
 *   T2  Same key + same payload, 10 parallel → 1 row, ≤1 notification, all 201/200
 *   T3  Same key + different amount → 409
 *   T4  Same key + different account_id → 409
 *   T5  Same key + different payment_date → 409
 *   T6  Same key from a second staff user → 409, no payment data in body
 *   T7  Missing Idempotency-Key header → 400
 *   T8  Malformed key (not UUID v4) → 400
 *   T9  7-param RPC caller (admin direct-collection path) still works → no crash
 *   T10 201 response shape contains all 11 required keys
 *   T11 200-duplicate response shape contains same 11 keys as 201
 */

import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = Object.fromEntries(
  readFileSync(path.join(__dirname, "../.env"), "utf8")
    .split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);

const BASE = `http://127.0.0.1:${process.env.TEST_PORT || env.PORT || 5001}/api`;

// ─── env guards ───────────────────────────────────────────────────────────────
const REQUIRED_ENV = [
  "TEST_ADMIN_EMAIL", "TEST_ADMIN_PASSWORD",
  "TEST_STAFF_USERNAME", "TEST_STAFF_PASSWORD",
  "TEST_STAFF2_USERNAME", "TEST_STAFF2_PASSWORD",
  "TEST_CUSTOMER_ID", "TEST_ACCOUNT_ID",
];
const missing = REQUIRED_ENV.filter((k) => !env[k]);
if (missing.length > 0) {
  console.error("❌ Missing required .env keys:", missing.join(", "));
  console.error("   Add them to .env and re-run.");
  process.exit(1);
}

// ─── helpers ──────────────────────────────────────────────────────────────────
let pass = 0, fail = 0;

function ok(label, cond, detail = "") {
  const icon = cond ? "✅" : "❌";
  if (cond) pass++; else fail++;
  console.log(`${icon} ${label}${detail ? "  →  " + detail : ""}`);
}

function section(title) {
  console.log(`\n${"─".repeat(60)}\n  ${title}\n${"─".repeat(60)}`);
}

function uuid() {
  // crypto.randomUUID is available in Node 18+
  return crypto.randomUUID();
}

async function req(method, urlPath, { body, cookies, idKey } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (cookies)  headers["Cookie"] = cookies;
  if (idKey)    headers["Idempotency-Key"] = idKey;
  const r = await fetch(`${BASE}${urlPath}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json;
  try { json = await r.json(); } catch { json = {}; }
  // Capture Set-Cookie for subsequent requests
  const setCookie = r.headers.get("set-cookie") || "";
  return { status: r.status, body: json, setCookie };
}

async function loginCookie(username, password) {
  const r = await req("POST", "/auth/staff/login", {
    body: { username, password },
  });
  if (r.status !== 200) {
    throw new Error(`Login failed for ${username}: ${r.status} ${JSON.stringify(r.body)}`);
  }
  // Extract cookie string from Set-Cookie header (simplistic; works for tests)
  return r.setCookie.split(/,(?=[^ ])/).map((c) => c.split(";")[0].trim()).join("; ");
}

// ─── Shared test data ─────────────────────────────────────────────────────────
const CUSTOMER_ID  = env.TEST_CUSTOMER_ID;
const ACCOUNT_ID   = env.TEST_ACCOUNT_ID;
const PAYMENT_DATE = new Date().toISOString().slice(0, 10); // today

const PAYLOAD = {
  customer_id:  CUSTOMER_ID,
  account_id:   ACCOUNT_ID,
  amount:       1.00,
  payment_date: PAYMENT_DATE,
};

const RESPONSE_KEYS = [
  "id", "customer_id", "customer_name", "customer_code",
  "account_id", "account_number", "scheme",
  "amount", "payment_date", "status", "submitted_by",
];

// ─── Setup: login both staff users ───────────────────────────────────────────
let staff1Cookies, staff2Cookies;

console.log("\n⏳ Logging in staff accounts…");
try {
  staff1Cookies = await loginCookie(env.TEST_STAFF_USERNAME, env.TEST_STAFF_PASSWORD);
  console.log("  staff1 ✓");
} catch (e) {
  console.error(`  ❌ ${e.message}`);
  process.exit(1);
}
try {
  staff2Cookies = await loginCookie(env.TEST_STAFF2_USERNAME, env.TEST_STAFF2_PASSWORD);
  console.log("  staff2 ✓");
} catch (e) {
  console.error(`  ❌ ${e.message}`);
  process.exit(1);
}

// ─── T10: 201 response shape ──────────────────────────────────────────────────
section("T10 / T1 — 201 shape + sequential duplicate");

const keyT1 = uuid();
const r1a = await req("POST", "/staff/collections", {
  body:    PAYLOAD,
  cookies: staff1Cookies,
  idKey:   keyT1,
});

ok("T10: 201 on first insert", r1a.status === 201,
  `status=${r1a.status}`);

const p1 = r1a.body?.data?.payment;
ok("T10: payment exists in 201 body", !!p1);
const missing10 = RESPONSE_KEYS.filter((k) => !(k in (p1 || {})));
ok("T10: all 11 keys present in 201", missing10.length === 0,
  missing10.length > 0 ? `missing: ${missing10.join(", ")}` : "");
ok("T10: status is PENDING", p1?.status === "PENDING");
ok("T10: duplicate flag is false", r1a.body?.data?.duplicate === false);

// ─── T1: sequential duplicate ─────────────────────────────────────────────────
const r1b = await req("POST", "/staff/collections", {
  body:    PAYLOAD,
  cookies: staff1Cookies,
  idKey:   keyT1,
});

ok("T1: second request is 200", r1b.status === 200,
  `status=${r1b.status}`);
ok("T1: duplicate flag is true", r1b.body?.data?.duplicate === true);
ok("T1: same payment id as first", r1b.body?.data?.payment?.id === p1?.id);
ok("T1: notification_created is false on duplicate", r1b.body?.data?.notification_created === false);

// ─── T11: duplicate 200 response shape ───────────────────────────────────────
section("T11 — 200-duplicate response shape");

const pDup = r1b.body?.data?.payment;
const missing11 = RESPONSE_KEYS.filter((k) => !(k in (pDup || {})));
ok("T11: all 11 keys present in 200-duplicate", missing11.length === 0,
  missing11.length > 0 ? `missing: ${missing11.join(", ")}` : "");

// ─── T2: 10 parallel requests with the same key ───────────────────────────────
section("T2 — 10 parallel requests (same key)");

const keyT2 = uuid();
const parallelResults = await Promise.all(
  Array.from({ length: 10 }, () =>
    req("POST", "/staff/collections", {
      body:    PAYLOAD,
      cookies: staff1Cookies,
      idKey:   keyT2,
    }),
  ),
);

const statuses = parallelResults.map((r) => r.status);
const created  = statuses.filter((s) => s === 201).length;
const dups     = statuses.filter((s) => s === 200).length;
const errors   = statuses.filter((s) => s !== 201 && s !== 200).length;
const paymentIds = new Set(
  parallelResults.map((r) => r.body?.data?.payment?.id).filter(Boolean),
);

ok("T2: exactly 1 payment created (201)", created === 1,
  `created=${created}`);
ok("T2: 9 duplicates (200)", dups === 9,
  `dups=${dups}`);
ok("T2: 0 errors (no 500/409)", errors === 0,
  `errors=${errors}, statuses=${statuses.join(",")}`);
ok("T2: all responses reference the same payment id", paymentIds.size === 1,
  `distinct ids=${paymentIds.size}`);
ok("T2: all duplicate responses have notification_created=false",
  parallelResults.filter((r) => r.status === 200)
    .every((r) => r.body?.data?.notification_created === false));

// ─── T3: same key, different amount ──────────────────────────────────────────
section("T3 — same key, different amount");

const keyT3 = uuid();
// First insert
await req("POST", "/staff/collections", {
  body: PAYLOAD, cookies: staff1Cookies, idKey: keyT3,
});
// Same key, different amount
const r3 = await req("POST", "/staff/collections", {
  body:    { ...PAYLOAD, amount: PAYLOAD.amount + 500 },
  cookies: staff1Cookies,
  idKey:   keyT3,
});
ok("T3: 409 on different amount", r3.status === 409,
  `status=${r3.status} msg=${r3.body?.message}`);
ok("T3: message mentions different payment", /different payment/i.test(r3.body?.message || ""));
ok("T3: no payment data in 409 body", !r3.body?.data?.payment);

// ─── T4: same key, different account_id ──────────────────────────────────────
section("T4 — same key, different account_id");

const keyT4 = uuid();
await req("POST", "/staff/collections", {
  body: PAYLOAD, cookies: staff1Cookies, idKey: keyT4,
});
const r4 = await req("POST", "/staff/collections", {
  body:    { ...PAYLOAD, account_id: uuid() },   // random UUID, different account
  cookies: staff1Cookies,
  idKey:   keyT4,
});
ok("T4: 409 on different account", r4.status === 409,
  `status=${r4.status}`);

// ─── T5: same key, different payment_date ────────────────────────────────────
section("T5 — same key, different payment_date");

const keyT5 = uuid();
await req("POST", "/staff/collections", {
  body: PAYLOAD, cookies: staff1Cookies, idKey: keyT5,
});
const r5 = await req("POST", "/staff/collections", {
  body:    { ...PAYLOAD, payment_date: "2020-01-01" },
  cookies: staff1Cookies,
  idKey:   keyT5,
});
ok("T5: 409 on different date", r5.status === 409,
  `status=${r5.status}`);

// ─── T6: same key from a different staff user ─────────────────────────────────
section("T6 — same key from a different staff (cross-staff leak check)");

const keyT6 = uuid();
// staff1 inserts first
const r6a = await req("POST", "/staff/collections", {
  body: PAYLOAD, cookies: staff1Cookies, idKey: keyT6,
});
ok("T6: staff1 first insert is 201", r6a.status === 201,
  `status=${r6a.status}`);

// staff2 reuses the same key
const r6b = await req("POST", "/staff/collections", {
  body:    PAYLOAD,
  cookies: staff2Cookies,
  idKey:   keyT6,
});
ok("T6: staff2 gets 409", r6b.status === 409,
  `status=${r6b.status} msg=${r6b.body?.message}`);
ok("T6: message is 'Idempotency-Key already used'",
  r6b.body?.message === "Idempotency-Key already used",
  `msg=${r6b.body?.message}`);
ok("T6: no payment data exposed to staff2", !r6b.body?.data?.payment,
  JSON.stringify(r6b.body?.data));

// ─── T7: missing Idempotency-Key header ──────────────────────────────────────
section("T7 — missing Idempotency-Key header");

const r7 = await req("POST", "/staff/collections", {
  body:    PAYLOAD,
  cookies: staff1Cookies,
  // no idKey
});
ok("T7: 400 on missing key", r7.status === 400,
  `status=${r7.status} msg=${r7.body?.message}`);
ok("T7: no row created (message mentions key)", /idempotency/i.test(r7.body?.message || ""));

// ─── T8: malformed key ────────────────────────────────────────────────────────
section("T8 — malformed Idempotency-Key");

const r8 = await req("POST", "/staff/collections", {
  body:    PAYLOAD,
  cookies: staff1Cookies,
  idKey:   "not-a-uuid",
});
ok("T8: 400 on malformed key", r8.status === 400,
  `status=${r8.status} msg=${r8.body?.message}`);

// ─── T9: 7-param admin caller still works ────────────────────────────────────
// The admin direct-collection path in admin.service.js calls submit_payment
// with 7 named args (no p_idempotency_key). After the migration the 8th param
// defaults to NULL — the INSERT runs without a key and ON CONFLICT never fires.
// We test this by verifying the admin can create a collection via the admin API.
section("T9 — admin direct-collection (7-arg RPC path) still works");

const adminLoginRes = await req("POST", "/auth/admin/login", {
  body: { email: env.TEST_ADMIN_EMAIL, password: env.TEST_ADMIN_PASSWORD },
});
const adminCookies = adminLoginRes.setCookie
  .split(/,(?=[^ ])/)
  .map((c) => c.split(";")[0].trim())
  .join("; ");

ok("T9: admin login succeeds", adminLoginRes.status === 200,
  `status=${adminLoginRes.status}`);

if (adminLoginRes.status === 200) {
  // admin/collections uses a different schema; we just want to confirm
  // the server does not throw PGRST203 "ambiguous function call"
  const r9 = await req("POST", "/admin/collections", {
    body: {
      customer_id:  CUSTOMER_ID,
      account_id:   ACCOUNT_ID,
      amount:       1.00,
      payment_date: PAYMENT_DATE,
    },
    cookies: adminCookies,
    idKey:   uuid(),
  });
  // 201 = worked, 400/404 = business rule (customer/account issue) — both prove no PGRST203
  ok("T9: no PGRST203 ambiguity error from server",
    r9.status !== 500 && !/ambiguous/i.test(JSON.stringify(r9.body)),
    `status=${r9.status}`);
}

// ─── Summary ─────────────────────────────────────────────────────────────────
console.log(`\n${"═".repeat(60)}`);
console.log(`  Results: ${pass} passed, ${fail} failed`);
console.log(`${"═".repeat(60)}\n`);

if (fail > 0) process.exit(1);

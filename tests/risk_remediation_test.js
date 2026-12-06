'use strict';
/**
 * risk_remediation_test.js
 *
 * Verifies the two production-risk fixes:
 *   1. Audit persistence failure is detected and surfaced (never silent).
 *   2. Rate limiter: shared counters, fail-open on Redis failure.
 *
 * Run: node tests/risk_remediation_test.js
 * No server required. Uses the real Supabase DB for the happy-path
 * audit insert (and deletes the test row afterwards).
 */
process.env.NODE_ENV = process.env.NODE_ENV || "test";
require("dotenv").config(); // must run BEFORE any src/ require

let pass = 0, fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log(`  ✅ ${label}`); }
  else      { fail++; console.log(`  ❌ ${label}${detail ? " -- " + detail : ""}`); }
}

// ─────────────────────────────────────────────────────────────────────────────
// PART 1 — Audit persistence failure handling
// ─────────────────────────────────────────────────────────────────────────────

async function auditFailureTests() {
  console.log("\n── 1. Audit persistence failure handling ──\n");

  // 1a. logAction with a failing Supabase client:
  //     must return { persisted: false } and never throw.
  {
    const supabase = require("../src/config/supabase.js");
    const audit = require("../src/services/audit.service.js");

    // Simulate a DB outage: every query on audit_logs throws.
    const origFrom = supabase.from.bind(supabase);
    supabase.from = (table) => {
      if (table === "audit_logs") {
        return { insert: () => Promise.resolve({ error: { code: "ECONNREFUSED", message: "simulated connection reset" } }) };
      }
      return origFrom(table);
    };

    let result, threw = false;
    try {
      result = await audit.logAction({
        actorId: "11111111-1111-4111-8111-111111111111", actorRole: "ADMIN",
        action: "TEST_ACTION", entityType: "tests", entityId: null,
        metadata: { simulated: "db-outage" },
      });
    } catch (e) { threw = true; }
    supabase.from = origFrom; // restore immediately

    ok("logAction does NOT throw on DB outage", !threw);
    ok("logAction returns persisted:false on DB outage",
      result && result.persisted === false,
      JSON.stringify(result));
  }

  // 1b. Happy path: real DB, expect persisted:true, row visible, then cleaned.
  {
    const audit = require("./../src/services/audit.service.js");
    const supabase = require("./../src/config/supabase.js");

    const entityId = "00000000-0000-4000-8000-000000000001";
    const r = await audit.logAction({
      actorId: null, actorRole: "ADMIN",
      action: "TEST_AUDIT_ROW", entityType: "tests", entityId,
      metadata: { probe: true },
    });
    ok("logAction returns persisted:true on live DB", r.persisted === true);

    const { data: row } = await supabase
      .from("audit_logs").select("id, action, actor_role, metadata")
      .eq("action", "TEST_AUDIT_ROW").eq("entity_id", entityId)
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    ok("Audit row IS in the database", !!row);
    ok("Audit row actor_role = ADMIN", row?.actor_role === "ADMIN");
    ok("Audit row metadata persisted", row?.metadata?.probe === true);

    if (row) {
      await supabase.from("audit_logs").delete().eq("id", row.id);
      ok("Test row cleaned up (no residue)", true);
    }
  }

  // 1c. Integrity check on the live DB (read-only).
  {
    const audit = require("./../src/services/audit.service.js");
    try {
      const { missing } = await audit.findMissingAuditRecords(200);
      console.log(`     (integrity: ${missing.length} payments with missing audit actions)`);
      ok("findMissingAuditRecords executes without error", Array.isArray(missing));
    } catch (e) {
      ok("findMissingAuditRecords executes without error", false, e.message);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// PART 2 — Rate limiter
// ─────────────────────────────────────────────────────────────────────────────

function makeReq(ip) {
  return { ip, socket: { remoteAddress: ip } };
}
function makeRes() {
  const out = { statusCode: 200, headers: {}, body: null };
  out.set = (k, v) => { out.headers[k.toLowerCase()] = v; return out; };
  out.status = (c) => { out.statusCode = c; return out; };
  out.json = (b) => { out.body = b; return out; };
  return out;
}

async function fire(mw, ip) {
  const req = makeReq(ip), res = makeRes();
  // mw is async and never throws (hit() never rejects);
  // next() may not be called on the 429 path, so we do NOT wait for it.
  await mw(req, res, () => {});
  return res;
}

async function rateLimitTests() {
  console.log("\n── 2. Rate limiter: shared store, fail-open, policies ──\n");

  const { MemoryStore, RedisStore, _setStoreForTests, hit } = require("../src/utils/rate-limit-store.js");
  const { createRateLimit } = require("../src/middleware/rate-limit.middleware.js");

  // 2a. Shared store across two limiter instances ("two servers").
  {
    const shared = new MemoryStore();
    _setStoreForTests(shared);
    const serverA = createRateLimit({ windowMs: 60_000, max: 5, prefix: "t:login", message: "limited" });
    const serverB = createRateLimit({ windowMs: 60_000, max: 5, prefix: "t:login", message: "limited" });

    for (let i = 0; i < 5; i++) await fire(serverA, "1.2.3.4");
    const sixthOnB = await fire(serverB, "1.2.3.4");       // different instance, same store
    ok("5 hits on instance A, 6th on instance B → 429", sixthOnB.statusCode === 429,
      `status=${sixthOnB.statusCode}`);
    ok("429 body carries retryAfter", Number.isFinite(sixthOnB.body?.retryAfter));
    ok("Retry-After header set", !!sixthOnB.headers["retry-after"]);

    const otherIp = await fire(serverB, "5.6.7.8");
    ok("Different IP unaffected by other IP's limit", otherIp.statusCode === 200);
  }

  // 2b. Fail-open: Redis unreachable → limiter still limits via memory.
  {
    const deadRedis = new RedisStore("redis://127.0.0.1:9");
    await new Promise(r => setTimeout(r, 1500));           // let connect() fail
    ok("RedisStore not ready when Redis unreachable", deadRedis.ready === false);

    _setStoreForTests(deadRedis);
    const mw = createRateLimit({ windowMs: 60_000, max: 5, prefix: "t:fail", message: "limited" });

    const results = [];
    for (let i = 0; i < 7; i++) results.push(await fire(mw, "9.9.9.9"));
    const statuses = results.map(r => r.statusCode);
    ok("First 5 requests pass under dead Redis (fail-open, memory keeps counting)",
      statuses.slice(0, 5).every(s => s === 200), JSON.stringify(statuses));
    ok("6th+ request still 429 (limiting NOT disabled)",
      statuses.slice(5).every(s => s === 429), JSON.stringify(statuses));
  }

  // 2c. Response format unchanged vs legacy contract.
  {
    const shared = new MemoryStore();
    _setStoreForTests(shared);
    const mw = createRateLimit({ windowMs: 60_000, max: 1, prefix: "t:fmt", message: "Too many requests. Please slow down and try again shortly." });
    await fire(mw, "10.0.0.1");
    const limited = await fire(mw, "10.0.0.1");
    ok("429 shape: { success:false, message, retryAfter }",
      limited.body?.success === false && typeof limited.body?.message === "string" && Number.isFinite(limited.body?.retryAfter));
  }

  // restore default store (memory in this process — no REDIS_URL set)
  _setStoreForTests(new MemoryStore());
}

// ─────────────────────────────────────────────────────────────────────────────
(async () => {
  await auditFailureTests();
  await rateLimitTests();
  console.log(`\n${"═".repeat(50)}\n  RESULTS:  ✅ ${pass}  ❌ ${fail}\n${"═".repeat(50)}`);
  process.exit(fail > 0 ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

'use strict';
/**
 * Admin Collection API – audit test suite
 * Run: node tests/collection_audit_test.js
 * Requires server already running (PORT env or 5000)
 */
const http = require('http');
const crypto = require('crypto');
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

const PORT = process.env.TEST_PORT || process.env.PORT || 5000;
const BASE = `http://localhost:${PORT}`;
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);

let pass = 0, fail = 0;

function req(method, path, body, token) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: 'localhost', port: Number(PORT), path, method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
    };
    const r = http.request(opts, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch { resolve({ status: res.statusCode, body: data }); }
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

function ok(label, cond, detail) {
  if (cond) { pass++; console.log(`  ✅ ${label}`); }
  else       { fail++; console.log(`  ❌ ${label}${detail ? ' -- ' + detail : ''}`); }
}

async function login(path, email, password) {
  const r = await req('POST', path, { email, password });
  // Response shape: { session: { access_token } }
  return r.body?.session?.access_token || r.body?.data?.accessToken || null;
}

async function main() {
  const ts = Date.now();

  // ── Admin auth ─────────────────────────────────────────────────────────────
  const adminToken = await login('/api/auth/login',
    process.env.TEST_ADMIN_EMAIL, process.env.TEST_ADMIN_PASSWORD);
  ok('Admin login', !!adminToken);

  // ── Setup: customer + account ─────────────────────────────────────────────
  const phone = `9${ts.toString().slice(-9)}`;
  const custEmail = `auditcol${ts}@hisaabsaathi.local`;
  const custR = await req('POST', '/api/admin/customers', {
    full_name: `ColAudit ${ts}`, phone,
    email: custEmail, password: 'Test@1234',
    aadhaar_number: ts.toString().slice(0, 12),
  }, adminToken);
  ok('Create test customer', custR.status === 201, custR.body?.message);
  const custId = custR.body?.data?.customer?.id;

  const acctR = await req('POST', `/api/admin/customers/${custId}/accounts`, {
    account_name: 'AuditAcct', scheme: 'DAILY', frequency: 'DAILY',
    collection_amount: 100, start_date: '2026-01-01', maturity_date: '2026-12-31',
  }, adminToken);
  ok('Create test account', acctR.status === 201, acctR.body?.message);
  const acctId = acctR.body?.data?.account?.id;

  // ── GET /api/admin/collections ────────────────────────────────────────────
  const listR = await req('GET', '/api/admin/collections', null, adminToken);
  ok('GET /admin/collections → 200', listR.status === 200);
  ok('Response has payments array', Array.isArray(listR.body?.data?.payments));
  ok('Response has pagination', !!listR.body?.pagination);

  const listUnauth = await req('GET', '/api/admin/collections', null, null);
  ok('GET /admin/collections unauthenticated → 401', listUnauth.status === 401);

  const listPend = await req('GET', '/api/admin/collections?status=PENDING', null, adminToken);
  ok('Filter status=PENDING → 200', listPend.status === 200);
  const allPending = (listPend.body?.data?.payments || []).every(p => p.status === 'PENDING');
  ok('All returned rows are PENDING', allPending);

  const listBad = await req('GET', '/api/admin/collections?status=INVALID', null, adminToken);
  ok('Filter status=INVALID → 400', listBad.status === 400);

  // ── POST /api/admin/collections (admin direct collection) ─────────────────
  const ikey = crypto.randomUUID();
  const addR = await req('POST', '/api/admin/collections', {
    customer_id: custId, account_id: acctId,
    amount: 100, payment_date: '2026-11-25', idempotency_key: ikey,
  }, adminToken);
  ok('POST /admin/collections creates payment → 201', addR.status === 201, addR.body?.message);
  ok('New payment is APPROVED', addR.body?.data?.payment?.status === 'APPROVED');
  const directPayId = addR.body?.data?.payment?.id;

  // duplicate ikey → 200 duplicate=true
  const dupR = await req('POST', '/api/admin/collections', {
    customer_id: custId, account_id: acctId,
    amount: 100, payment_date: '2026-11-25', idempotency_key: ikey,
  }, adminToken);
  ok('Duplicate ikey → 200 duplicate=true',
    dupR.status === 200 && dupR.body?.data?.duplicate === true);

  // missing amount → 400
  const noAmtR = await req('POST', '/api/admin/collections', {
    customer_id: custId, account_id: acctId,
    payment_date: '2026-11-25', idempotency_key: crypto.randomUUID(),
  }, adminToken);
  ok('Missing amount → 400', noAmtR.status === 400);

  // negative amount → 400
  const negR = await req('POST', '/api/admin/collections', {
    customer_id: custId, account_id: acctId,
    amount: -50, payment_date: '2026-11-25', idempotency_key: crypto.randomUUID(),
  }, adminToken);
  ok('Negative amount → 400', negR.status === 400);

  // invalid customer UUID → 400
  const badCustR = await req('POST', '/api/admin/collections', {
    customer_id: 'not-a-uuid', account_id: acctId,
    amount: 100, payment_date: '2026-11-25', idempotency_key: crypto.randomUUID(),
  }, adminToken);
  ok('Invalid customer_id → 400', badCustR.status === 400);

  // unauthenticated → 401
  const addUnauthR = await req('POST', '/api/admin/collections', {
    customer_id: custId, account_id: acctId,
    amount: 100, payment_date: '2026-11-25', idempotency_key: crypto.randomUUID(),
  }, null);
  ok('POST unauthenticated → 401', addUnauthR.status === 401);

  // ── Audit row: admin direct collection (THE FIXED BUG) ────────────────────
  const { data: auditDirect } = await sb.from('audit_logs')
    .select('action,actor_role,metadata')
    .eq('action', 'PAYMENT_SUBMIT')
    .eq('entity_id', directPayId)
    .maybeSingle();
  ok('Audit: PAYMENT_SUBMIT row exists for admin direct', !!auditDirect, 'BUG FIX VERIFICATION');
  ok('Audit SUBMIT: actor_role=ADMIN', auditDirect?.actor_role === 'ADMIN');
  ok('Audit SUBMIT: metadata.direct=true', auditDirect?.metadata?.direct === true);

  // ── Staff setup + submit PENDING ──────────────────────────────────────────
  const stfEmail = `auditstaff${ts}@hisaabsaathi.local`;
  const stfR = await req('POST', '/api/admin/staff', {
    full_name: `AuditStaff ${ts}`, username: `auditstaff${ts}`,
    email: stfEmail, password: 'Staff@1234',
    staff_code: `STF${ts.toString().slice(-5)}`,
  }, adminToken);
  ok('Create test staff → 201', stfR.status === 201, stfR.body?.message);

  const stfToken = await login('/api/auth/staff/login', stfEmail, 'Staff@1234');
  ok('Staff login', !!stfToken);

  const subR = await req('POST', '/api/staff/collections', {
    customer_id: custId, account_id: acctId,
    amount: 50, payment_date: '2026-11-25',
    idempotency_key: crypto.randomUUID(),
  }, stfToken);
  ok('Staff submits PENDING collection → 201', subR.status === 201, subR.body?.message);
  const pendId = subR.body?.data?.payment?.id;

  // ── GET /api/admin/collections/:id ────────────────────────────────────────
  const getR = await req('GET', `/api/admin/collections/${pendId}`, null, adminToken);
  ok('GET /admin/collections/:id → 200', getR.status === 200);
  ok('Payment is PENDING', getR.body?.data?.payment?.status === 'PENDING');

  // ── APPROVE ───────────────────────────────────────────────────────────────
  const appUnauthR = await req('PUT', `/api/admin/collections/${pendId}/approve`, {}, null);
  ok('Approve unauthenticated → 401', appUnauthR.status === 401);

  const appStaffR = await req('PUT', `/api/admin/collections/${pendId}/approve`, {}, stfToken);
  ok('Staff cannot approve → 403', appStaffR.status === 403);

  const appR = await req('PUT', `/api/admin/collections/${pendId}/approve`, {
    receipt_number: `RCPT-${ts}`,
  }, adminToken);
  ok('Approve succeeds → 200', appR.status === 200, appR.body?.message);
  ok('Status is APPROVED', appR.body?.data?.payment?.status === 'APPROVED');

  const dblAppR = await req('PUT', `/api/admin/collections/${pendId}/approve`, {
    receipt_number: 'RCPT-DOUBLE',
  }, adminToken);
  ok('Double approve → 400', dblAppR.status === 400);

  // DB check
  const { data: dbPay } = await sb.from('payments')
    .select('status,approved_by,approved_at').eq('id', pendId).single();
  ok('DB: status=APPROVED', dbPay?.status === 'APPROVED');
  ok('DB: approved_by set', !!dbPay?.approved_by);
  ok('DB: approved_at set', !!dbPay?.approved_at);

  // Audit
  const { data: auditApp } = await sb.from('audit_logs')
    .select('action,actor_role').eq('action', 'PAYMENT_APPROVE').eq('entity_id', pendId).maybeSingle();
  ok('Audit: PAYMENT_APPROVE row exists', !!auditApp);
  ok('Audit APPROVE: actor_role=ADMIN', auditApp?.actor_role === 'ADMIN');

  // ── REJECT ────────────────────────────────────────────────────────────────
  const subR2 = await req('POST', '/api/staff/collections', {
    customer_id: custId, account_id: acctId,
    amount: 50, payment_date: '2026-11-25',
    idempotency_key: crypto.randomUUID(),
  }, stfToken);
  const rejId = subR2.body?.data?.payment?.id;

  const rejNoReasonR = await req('PUT', `/api/admin/collections/${rejId}/reject`, {}, adminToken);
  ok('Reject missing reason → 400', rejNoReasonR.status === 400);

  const rejR = await req('PUT', `/api/admin/collections/${rejId}/reject`, {
    rejection_reason: 'Audit test rejection',
  }, adminToken);
  ok('Reject succeeds → 200', rejR.status === 200, rejR.body?.message);
  ok('Status is REJECTED', rejR.body?.data?.payment?.status === 'REJECTED');

  const dblRejR = await req('PUT', `/api/admin/collections/${rejId}/reject`, {
    rejection_reason: 'Again',
  }, adminToken);
  ok('Double reject → 400', dblRejR.status === 400);

  const { data: auditRej } = await sb.from('audit_logs')
    .select('action,actor_role').eq('action', 'PAYMENT_REJECT').eq('entity_id', rejId).maybeSingle();
  ok('Audit: PAYMENT_REJECT row exists', !!auditRej);
  ok('Audit REJECT: actor_role=ADMIN', auditRej?.actor_role === 'ADMIN');

  // ── REVERSE ───────────────────────────────────────────────────────────────
  const revR = await req('PUT', `/api/admin/collections/${pendId}/reverse`, {
    reversal_reason: 'Audit test reversal',
  }, adminToken);
  ok('Reverse succeeds → 200', revR.status === 200, revR.body?.message);
  ok('Status is REVERSED', revR.body?.data?.payment?.status === 'REVERSED');

  const dblRevR = await req('PUT', `/api/admin/collections/${pendId}/reverse`, {
    reversal_reason: 'Again',
  }, adminToken);
  ok('Double reverse → 400', dblRevR.status === 400);

  const { data: auditRev } = await sb.from('audit_logs')
    .select('action,actor_role,metadata').eq('action', 'PAYMENT_REVERSE').eq('entity_id', pendId).maybeSingle();
  ok('Audit: PAYMENT_REVERSE row exists', !!auditRev);
  ok('Audit REVERSE: actor_role=ADMIN', auditRev?.actor_role === 'ADMIN');
  ok('Audit REVERSE: metadata has reversal_reason', !!auditRev?.metadata);

  // ── Customer isolation ────────────────────────────────────────────────────
  const custToken = await login('/api/auth/customer/login', custEmail, 'Test@1234');
  ok('Customer login', !!custToken);

  const custListR = await req('GET', '/api/admin/collections', null, custToken);
  ok('Customer cannot GET /admin/collections → 403', custListR.status === 403);

  const custAddR = await req('POST', '/api/admin/collections', {
    customer_id: custId, account_id: acctId,
    amount: 100, payment_date: '2026-11-25', idempotency_key: crypto.randomUUID(),
  }, custToken);
  ok('Customer cannot POST /admin/collections → 403', custAddR.status === 403);

  // ── Pagination ────────────────────────────────────────────────────────────
  const pagR = await req('GET', '/api/admin/collections?page=1&limit=2', null, adminToken);
  ok('Pagination page=1&limit=2 → 200', pagR.status === 200);
  ok('payments.length <= 2', (pagR.body?.data?.payments?.length || 0) <= 2);
  ok('pagination.total present', pagR.body?.pagination?.total !== undefined);

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(50)}`);
  console.log(`Total: ${pass + fail} | Passed: ${pass} | Failed: ${fail}`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });

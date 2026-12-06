# HisaabSaathi v2 Backend

Express 5 + Supabase (Postgres + Auth) backend for a recurring-deposit collection
platform. Three roles: **Admin**, **Staff**, **Customer**. The live frontend is a
separate app (not part of this repo).

## Tech Stack

| Part | Choice |
|---|---|
| Runtime | Node.js >= 20, Express 5 |
| Database | Supabase (Postgres) + PostgREST |
| Auth | Supabase Auth, JWT in httpOnly cookies |
| Validation | Joi (request body) |
| Security | helmet, CORS (credentials), rate limiting (in-memory or Redis) |
| Perf | compression (gzip), per-route caches, server-side aggregate RPCs |
| Optional | Redis (`REDIS_URL`) for a shared rate-limit store |

## Quick Start

```bash
npm install
cp .env.example .env        # then fill in your real values
node src/server.js          # or: npm run dev (nodemon)
```

Server runs on `http://localhost:5000` (override with `PORT`).

Health checks:
- `GET /api/health` — server alive
- `GET /api/health/database` — Supabase reachable

### Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `SUPABASE_URL` | yes | Supabase project URL |
| `SUPABASE_SECRET_KEY` | yes | `service_role` key (bypasses RLS) |
| `SUPABASE_PUBLISHABLE_KEY` | yes | `anon` key (used for Auth sign-in) |
| `CLIENT_URLS` | yes | Comma-separated CORS origins |
| `PORT` / `NODE_ENV` | no | Defaults: 5000 / development |
| `TEST_ADMIN_EMAIL` / `TEST_ADMIN_PASSWORD` | no | Test credentials, dev only |
| `REDIS_URL` | no | Shared rate-limit store; unset = in-memory |
| `INCLUDE_TOKENS_IN_BODY` | no | Set `false` (default) once the frontend uses cookies. `true` only to unblock legacy test scripts. |

Never commit `.env`. Real keys live only there.

## Authentication

All three logins return **httpOnly cookies** — the access token (1h) and
refresh token (7d, scoped to `/api/auth`). The browser sends them
automatically; the frontend must use `credentials: 'include'` on every
request (axios: `withCredentials = true`). `POST /api/auth/refresh` rotates
both cookies; `POST /api/auth/logout` clears them. When
`INCLUDE_TOKENS_IN_BODY=true`, tokens are ALSO placed in the response body
(legacy test-scripts mode).

| Role | Login endpoint |
|---|---|
| Admin | `POST /api/auth/login` (email + password) |
| Staff | `POST /api/auth/staff/login` (email + password) |
| Customer | `POST /api/auth/customer/login` (username + password) |

Every protected route reads `Authorization: Bearer <token>` **or** the
`accessToken` cookie, validates with Supabase, and checks
`profiles.status = ACTIVE`. Auth results are cached 5 minutes.

## Website Flow

### Admin
1. Login → cookies set, auth cache warmed.
2. Dashboard: `GET /api/admin/dashboard/summary` (30s cache, pre-warmed),
   `GET /api/admin/dashboard/recent-collections`, `GET /api/admin/dashboard/recent-notifications`.
3. Manage customers: `GET/POST /api/customers`, `GET /api/customers/:id`,
   `PATCH /api/admin/customers/:id/password`.
4. Create accounts and record collections:
   `POST /api/customers/:id/accounts`,
   `POST /api/customers/:id/accounts/:aId/payments` (APPROVED instantly, idempotency-key required),
   `GET /api/customers/:id/accounts/:aId/payments`.
5. Manage staff: `GET /api/admin/staff`, `POST /api/staff`,
   `GET /api/admin/staff/:id`, `PATCH /api/admin/staff/:id/status|password`.
6. Approve / reject / reverse pending staff collections:
   `POST /api/admin/collections/:id/approve|reject|reverse` — each notifies staff + customer.
7. Notifications and audit trail: `GET /api/admin/notifications`,
   `PATCH /api/admin/notifications/:id/read`, `GET /api/admin/audit`.

Admin-added collections are saved **APPROVED** and appear in balances
immediately (balances are derived live from payments, so no write-back race).

### Staff
1. Login → cookies.
2. Dashboard (own data only): `GET /api/staff/dashboard/summary`,
   `GET /api/staff/dashboard/recent-collections`.
3. Look up customers (read-only, ACTIVE): `GET /api/staff/customers`, `GET /api/staff/customers/:id`.
4. Submit a collection: `POST /api/staff/collections` → creates a **PENDING**
   payment, notifies all admins. Balances are NOT touched until approval.
   Idempotency key required (double-click safe).
5. Track own submissions: `GET /api/staff/collections`, `GET /api/staff/collections/:id`.
   Staff cannot approve/reject/reverse — admin only.

### Customer
1. No self-signup: an **admin creates** the customer (Supabase Auth user +
   profile + customer row) and shares the username/password.
2. Login by username → cookies.
3. Read-only portal: `GET /api/customer/me`, `GET /api/customer/dashboard/summary`,
   `GET /api/customer/accounts`, `GET /api/customer/accounts/:id`,
   `GET /api/customer/accounts/:id/payments`, `GET /api/customer/payments/:id`,
   `GET /api/customer/notifications`, `PATCH /api/customer/notifications/:id/read`.
   Ownership is enforced via `req.user.id` everywhere.

### Collection lifecycle

```
Staff submit          Admin direct add
      |                     |
   PENDING              APPROVED (instant)
      |                     |
 admin reviews      balance reflects immediately
      |
 approve ─► APPROVED ─► staff + customer notified, balance updated
 reject  ─► REJECTED  ─► staff + customer notified
 (later) reverse ─► REVERSED, balance corrected
```

Every mutation is written to `audit_logs` (who, what, when) and is
reconcilable via `scripts/reconcile-audit.mjs` if an audit insert ever fails
(reported as `audit_persisted: false`).

## Database

Migrations live in `supabase/migrations/` (21 files). Apply with the
Supabase CLI:

```bash
npx supabase db push            # or link + push
```

Key server-side pieces:
- RPCs: `submit_payment`, `approve_payment`, `reject_payment`,
  `reverse_payment`, `get_payment_summary`, `get_dashboard_summary`
  (all approve/reject/reverse are single atomic UPDATEs guarded by status,
  so double-approval is impossible).
- Performance indexes on `payments(status)`, `payments(payment_date,status)`,
  `notifications(recipient_id,created_at DESC)`, `profiles(username)`,
  `customers(user_id)`, `staff(user_id)` and more.

## Rate Limiting

- All `/api` routes: 100 requests / minute / IP.
- Login endpoints: 5 attempts / 15 minutes / IP → 429 with `Retry-After`.
- Set `REDIS_URL` to share limits across instances (fails open to
  in-memory if Redis is unreachable, with an ERROR log).

## Scripts & Tests

| Path | Purpose |
|---|---|
| `scripts/backup.mjs` / `verify-restore.mjs` | DB backup + restore verification (see `docs/BACKUP-RECOVERY.md`) |
| `scripts/reconcile-audit.mjs` | Backfill missing audit rows (dry-run default, `--apply` to execute) |
| `scripts/cleanup_test_data.mjs`, `cleanup_auth_users.mjs`, `generate_cleanup_sql.mjs` | Test-data cleanup utilities |
| `tests/test_admin_collections.mjs` | 63-test admin collection e2e suite |
| `tests/risk_remediation_test.js` | 16 risk/remediation tests |
| `tests/collection_audit_test.js` | Audit persistence suite |
| `tests/run_tests.mjs` | Broad e2e suite (auth, staff, customer portal) — needs `INCLUDE_TOKENS_IN_BODY=true` until updated for cookies |
| `run_tests.ps1` | Runs `collection_audit_test.js` against a local server |

Run a suite: start the server, then `node tests/test_admin_collections.mjs`.

## Not implemented

- Reporting module (`src/controllers/report.controller.js`,
  `report.service.js`, `report.routes.js` are empty stubs).
- Customer self-signup and customer-initiated payments (by design: admin
  creates customers; the portal is read-only).
- Frontend (separate repo / deployment).

## Project Structure

```
src/
  config/        supabase clients, env validation
  controllers/   request handlers (auth, admin, staff, customer, account, payment, notification)
  services/      business logic + caches
  routes/        express routers
  middleware/    auth, roles, validation, rate limit, errors
  validators/    Joi schemas
  utils/         logger, api-response
supabase/
  migrations/    SQL migrations + RPCs
scripts/         ops utilities
tests/           e2e suites
docs/            BACKUP-RECOVERY.md
```

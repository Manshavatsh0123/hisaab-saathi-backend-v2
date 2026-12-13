# HisaabSaathi – Staff Mobile App API Integration Guide

> **All values in this document are read directly from source code.**
> Base URL: `http://localhost:5000` (development) / `https://jama-saathi.onrender.com` (production)

---

## Table of Contents

1. [Common Response Format](#1-common-response-format)
2. [Auth: Tokens, Cookies, and Mobile Storage](#2-auth-tokens-cookies-and-mobile-storage)
3. [POST /api/auth/staff/login](#3-post-apiauthstafflogin)
4. [POST /api/auth/refresh](#4-post-apiauthrefresh)
5. [POST /api/auth/logout](#5-post-apiauthlogout)
6. [GET /api/staff/customers](#6-get-apistaffcustomers)
7. [GET /api/staff/customers/:customerId](#7-get-apistaffcustomerscustomerid)
8. [POST /api/staff/collections](#8-post-apistaffcollections)
9. [GET /api/staff/collections](#9-get-apistaffcollections)
10. [GET /api/staff/collections/:collectionId](#10-get-apistaffcollectionscollectionid)
11. [GET /api/admin/staff/:staffId — ACCESS NOTE](#11-get-apiadminstaffstaffid--access-note)
12. [Enums and Status Values](#12-enums-and-status-values)
13. [Screen-by-Screen Integration Flow](#13-screen-by-screen-integration-flow)
14. [Token Refresh Logic (App Code)](#14-token-refresh-logic-app-code)
15. [Rate Limits](#15-rate-limits)
16. [CORS and Cookie Notes for Mobile](#16-cors-and-cookie-notes-for-mobile)
17. [Bugs and Issues Found](#17-bugs-and-issues-found)
18. [Postman Collection JSON](#18-postman-collection-json)

---

## 1. Common Response Format

Every endpoint returns this envelope:

```json
{
  "success": true | false,
  "message": "Human-readable string",
  "data": { ... },
  "pagination": { ... }   // list endpoints only
}
```

**Success envelope (`AppSuccess`):**
```json
{
  "success": true,
  "message": "...",
  "data": { ... },
  "pagination": {           // present on paginated lists
    "page": 1,
    "limit": 20,
    "total": 45,
    "totalPages": 3
  }
}
```

**Error envelope:**
```json
{
  "success": false,
  "message": "Human-readable error",
  "errors": [ ... ]   // field-level validation errors (400 only)
}
```

**Date format:** ISO 8601 strings — `"2026-12-16"` for dates, `"2026-12-16T10:30:00.000Z"` for timestamps.  
**Amount format:** JavaScript `number` (e.g. `1000`, `1500.50`). Two decimal places max.  
**IDs:** UUID v4 strings everywhere.

---

## 2. Auth: Tokens, Cookies, and Mobile Storage

### Where are the tokens after login?

The backend sends tokens **in both places simultaneously** (controlled by `INCLUDE_TOKENS_IN_BODY` env var, which defaults to `true`):

| Location | Cookie name | Path | MaxAge | httpOnly |
|---|---|---|---|---|
| Cookie | `accessToken` | `/` | ~3600s (1 h) | ✅ Yes |
| Cookie | `refresh_token` | `/api/auth` | 604800s (7 days) | ✅ Yes |
| Response body | `session.access_token` | — | — | — |
| Response body | `session.refresh_token` | — | — | — |

**Cookie flags (development / `NODE_ENV != production`):**
- `httpOnly: true` — JS cannot read it
- `secure: false` — works over plain HTTP on localhost
- `sameSite: lax`

**Cookie flags (production / `NODE_ENV=production`):**
- `httpOnly: true`
- `secure: true` — HTTPS required
- `sameSite: none` — required because frontend (Vercel) and backend (Render) are different domains

### Which method should a React Native / Flutter app use?

**Use `Authorization: Bearer <token>` with the token from the response body.**

httpOnly cookies cannot be read from native app code, so the cookie path is for web browsers only. Your app must:

1. Read `session.access_token` and `session.refresh_token` from the **response body** after login.
2. Store both in **secure storage** (Keychain on iOS, EncryptedSharedPreferences / Keystore on Android). Never in plain AsyncStorage or SharedPreferences.
3. Send `Authorization: Bearer <access_token>` on every API call after login.
4. For token refresh, send `Authorization: Bearer <refresh_token>` or the cookie — see [Section 4](#4-post-apiauthrefresh) for the mobile-specific note.

The backend `requireAuth` middleware accepts **both** methods:
```
1. Authorization: Bearer <token>   ← mobile app uses this
2. req.cookies.accessToken          ← browser/web uses this
```

### Token expiry
- Access token: **~3600 seconds (1 hour)** — exact value is in `data.expires_in`
- Refresh token: **7 days** (Supabase default)

---

## 3. POST /api/auth/staff/login

**Screen:** Login screen  
**Auth required:** No  
**Rate limit:** 5 attempts per IP per 15 minutes

### Request

```
POST http://localhost:5000/api/auth/staff/login
Content-Type: application/json
```

**Body:**

| Field | Type | Required | Rules |
|---|---|---|---|
| `username` | string | ✅ | min 3 chars, trimmed, lowercased |
| `password` | string | ✅ | min 1 char |

> ⚠️ **Login changed from `email` to `username`.** Staff accounts use a synthetic email internally (`username@hisaabsaathi.local`). The client must send `username`, not an email address.

**Ready-to-paste example:**
```json
{
  "username": "test.01",
  "password": "test@123"
}
```

### Success response — `200`

```json
{
  "success": true,
  "message": "",
  "data": {
    "user": {
      "id": "d1db2fbb-4c1c-4f32-86a5-ee76876e8cf2",
      "username": "test.01",
      "full_name": "Test Staff One",
      "role": "STAFF",
      "staff_code": "STF-1234567890"
    },
    "expires_in": 3600
  },
  "session": {
    "access_token": "eyJhbGc...",
    "refresh_token": "v1.refresh...",
    "expires_at": 1736000000,
    "expires_in": 3600
  }
}
```

> `session` is present when `INCLUDE_TOKENS_IN_BODY=true` (the default). The mobile app reads tokens from here.

**What to store after login:**
- `session.access_token` → secure storage, use in `Authorization: Bearer` header
- `session.refresh_token` → secure storage, used to get a new access token
- `data.user.id` → staff's profile UUID (use for display)
- `data.user.staff_code` → display on the home screen
- `data.expires_in` → schedule token refresh before this many seconds

### Error responses

| Status | Message | Cause |
|---|---|---|
| 400 | `"Username and password are required"` | Missing field |
| 400 | `"Username must be at least 3 characters"` | username too short |
| 429 | `"Too many login attempts..."` + `retryAfter` seconds | Rate limit (5/15min) |
| 401 | `"Invalid username or password"` | Username not found |
| 403 | `"Staff access required"` | Username belongs to ADMIN or CUSTOMER |
| 403 | `"Staff account is inactive"` | Account deactivated |
| 500 | `"Staff record not found"` | Staff row missing (contact admin) |

### curl

```bash
curl -X POST http://localhost:5000/api/auth/staff/login \
  -H "Content-Type: application/json" \
  -d '{"username":"test.01","password":"test@123"}'
```

---

## 4. POST /api/auth/refresh

**Screen:** Background — called automatically when access token is about to expire  
**Auth required:** No (token is in cookie or body)

> ⚠️ **Mobile app issue:** The refresh endpoint reads the refresh token from `req.cookies.refresh_token` only. A native app that cannot send cookies must pass the refresh token via the `Authorization` header instead.
>
> **Current behavior:** cookie-only. If you send `Authorization: Bearer <refresh_token>`, the endpoint will return 401 "Refresh session unavailable."
>
> **Workaround until a body-based refresh is added:** Store the refresh token and call `/api/auth/staff/login` again with stored credentials when the access token expires, OR call the refresh with the cookie by running a web view session. See [Section 17](#17-bugs-and-issues-found) for the tracked fix.

### Request

```
POST http://localhost:5000/api/auth/refresh
```

No body. Refresh token is read from the `refresh_token` cookie (browsers) or must be added to the request via a custom header (see bug note above).

### Success response — `200`

```json
{
  "success": true,
  "data": {
    "expires_in": 3600
  },
  "session": {
    "access_token": "eyJhbGc...(new token)",
    "refresh_token": "v1.refresh...(rotated)",
    "expires_at": 1736003600,
    "expires_in": 3600
  }
}
```

Both tokens rotate on every refresh. Store the new `access_token` and `refresh_token`.

### Error responses

| Status | Message | Cause |
|---|---|---|
| 401 | `"Refresh session unavailable. Please log in again."` | No refresh token found |
| 401 | `"Session expired. Please log in again."` | Refresh token expired or revoked |

---

## 5. POST /api/auth/logout

**Screen:** Settings / Profile — logout button  
**Auth required:** Yes (reads token from `Authorization: Bearer` or cookie)

### Request

```
POST http://localhost:5000/api/auth/logout
Authorization: Bearer <access_token>
```

No body required.

### Success response — `200`

```json
{
  "success": true,
  "message": "Logged out successfully"
}
```

**What happens internally:**
- Access token evicted from the server-side auth cache immediately
- Supabase session signed out (best-effort — ignores errors if token already expired)
- Both cookies cleared (`Max-Age=0`)

**What the app must do locally:**
- Delete `access_token` and `refresh_token` from secure storage
- Clear any in-memory user state
- Navigate to the Login screen

### Error responses

| Status | Message | Cause |
|---|---|---|
| 500 | `"Logout failed"` | Unhandled server error (rare) |

### curl

```bash
curl -X POST http://localhost:5000/api/auth/logout \
  -H "Authorization: Bearer <access_token>"
```

---

## 6. GET /api/staff/customers

**Screen:** Customer List screen — search and browse customers  
**Auth required:** Yes — `STAFF` role  
**Middleware:** `requireAuth` → `requireRole("STAFF")`

> Staff can see **all ACTIVE customers** (not just assigned ones). This is by design — collection agents need to find any customer.

### Request

```
GET http://localhost:5000/api/staff/customers
Authorization: Bearer <access_token>
```

**Query params:**

| Param | Type | Default | Min | Max | Description |
|---|---|---|---|---|---|
| `page` | integer | `1` | 1 | — | Page number |
| `limit` | integer | `20` | 1 | 100 | Items per page |
| `search` | string | — | — | 100 chars | Search by name, phone, or customer_code |

**Example with search:**
```
GET /api/staff/customers?search=john&page=1&limit=20
```

### Success response — `200`

```json
{
  "success": true,
  "message": "Customers fetched successfully",
  "data": {
    "customers": [
      {
        "id": "ef6b4cbc-9f22-49db-8434-9d0d87b4302b",
        "customer_code": "CUST-1234567890",
        "full_name": "John Doe",
        "phone": "9876543210",
        "alternate_phone": "9876543211",
        "status": "ACTIVE",
        "created_at": "2026-11-01T10:00:00.000Z"
      }
    ]
  },
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 45,
    "totalPages": 3
  }
}
```

**Fields to display on the list card:**
- `full_name` — primary label
- `customer_code` — secondary label
- `phone` — contact info
- `id` — navigate to detail screen

### Error responses

| Status | Message | Cause |
|---|---|---|
| 401 | `"Missing or invalid Authorization header"` | No token |
| 401 | `"Invalid or expired access token"` | Bad/expired token |
| 403 | `"STAFF access required"` | Wrong role |
| 500 | `"Failed to fetch customers"` | DB error |

### curl

```bash
curl "http://localhost:5000/api/staff/customers?search=john" \
  -H "Authorization: Bearer <access_token>"
```

---

## 7. GET /api/staff/customers/:customerId

**Screen:** Customer Detail screen — tap a customer in the list  
**Auth required:** Yes — `STAFF` role  
**URL param:** `customerId` — UUID v4

### Request

```
GET http://localhost:5000/api/staff/customers/ef6b4cbc-9f22-49db-8434-9d0d87b4302b
Authorization: Bearer <access_token>
```

### Success response — `200`

```json
{
  "success": true,
  "message": "Customer details fetched successfully",
  "data": {
    "customer": {
      "id": "ef6b4cbc-9f22-49db-8434-9d0d87b4302b",
      "customer_code": "CUST-1234567890",
      "full_name": "John Doe",
      "phone": "9876543210",
      "alternate_phone": "9876543211",
      "status": "ACTIVE",
      "created_at": "2026-11-01T10:00:00.000Z"
    },
    "accounts": [
      {
        "id": "29edcbfc-584e-4e2e-a4eb-3c79fe311b2e",
        "customer_id": "ef6b4cbc-9f22-49db-8434-9d0d87b4302b",
        "account_number": "ACC-001",
        "scheme": "MONTHLY",
        "account_name": "Home Loan",
        "collection_amount": 1500.00,
        "frequency": "MONTHLY",
        "start_date": "2026-01-01",
        "maturity_date": "2027-01-01",
        "previous_paid": 4500.00,
        "status": "ACTIVE"
      }
    ]
  }
}
```

> Only **ACTIVE** accounts are returned. The `accounts` array may be empty if the customer has no active accounts.

**Fields used on the Add Collection screen:**
- `accounts[].id` → `account_id` in the collection body
- `accounts[].collection_amount` → suggested amount for the collection
- `accounts[].scheme` / `frequency` → display info

### Error responses

| Status | Message | Cause |
|---|---|---|
| 400 | `"Customer ID must be a valid UUID"` | Malformed UUID in URL |
| 400 | `"Customer account is inactive"` | Customer is deactivated |
| 401 | `"Missing or invalid Authorization header"` | No token |
| 403 | `"STAFF access required"` | Wrong role |
| 404 | `"Customer not found"` | UUID not in DB |

### curl

```bash
curl "http://localhost:5000/api/staff/customers/ef6b4cbc-9f22-49db-8434-9d0d87b4302b" \
  -H "Authorization: Bearer <access_token>"
```

---

## 8. POST /api/staff/collections

**Screen:** Add Collection screen — submit a payment  
**Auth required:** Yes — `STAFF` role  
**Special header required:** `Idempotency-Key` (UUID v4) — prevents double-submit

### Request

```
POST http://localhost:5000/api/staff/collections
Authorization: Bearer <access_token>
Content-Type: application/json
Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000
```

**Body fields:**

| Field | Type | Required | Rules |
|---|---|---|---|
| `customer_id` | UUID string | ✅ | Must be a valid UUID of an ACTIVE customer |
| `account_id` | UUID string | ✅ | Must belong to that customer AND be ACTIVE |
| `amount` | number | ✅ | > 0, max 2 decimal places |
| `payment_date` | string | ✅ | ISO date `YYYY-MM-DD` |
| `reference_number` | string | ❌ | max 100 chars |
| `notes` | string | ❌ | max 500 chars |

**Rules for `amount`:**
- Must be `> 0`
- Max 2 decimal places (1000.50 ✅ / 1000.555 ❌)
- No upper cap enforced by this endpoint (the backend does not check if it exceeds the due amount)

**Rules for `payment_date`:**
- Must be a valid ISO date in `YYYY-MM-DD` format
- Future dates are **allowed** (your example `2026-12-16` is valid)
- Past dates are also allowed

**Ready-to-paste example:**
```json
{
  "customer_id": "ef6b4cbc-9f22-49db-8434-9d0d87b4302b",
  "account_id": "29edcbfc-584e-4e2e-a4eb-3c79fe311b2e",
  "amount": 1000,
  "payment_date": "2026-12-16",
  "reference_number": "REF-001",
  "notes": "Collected at door"
}
```

### Success response — `201` (new) or `200` (duplicate)

**New collection (201):**
```json
{
  "success": true,
  "message": "Collection submitted successfully",
  "data": {
    "payment": {
      "id": "727a56d2-cf63-4f46-a637-847749fba761",
      "customer_id": "ef6b4cbc-9f22-49db-8434-9d0d87b4302b",
      "customer_name": "John Doe",
      "customer_code": "CUST-1234567890",
      "account_id": "29edcbfc-584e-4e2e-a4eb-3c79fe311b2e",
      "account_number": "ACC-001",
      "scheme": "MONTHLY",
      "amount": 1000,
      "payment_date": "2026-12-16",
      "status": "PENDING",
      "submitted_by": "d1db2fbb-4c1c-4f32-86a5-ee76876e8cf2"
    },
    "notification_created": true,
    "duplicate": false
  }
}
```

**Duplicate (200) — same `Idempotency-Key` sent again:**
```json
{
  "success": true,
  "message": "Duplicate request — original collection returned",
  "data": {
    "payment": { ... },
    "notification_created": false,
    "duplicate": true
  }
}
```

**What to show the user:**
- Status is always `"PENDING"` on creation — the admin must approve it
- Show `payment.id` and `payment.status` on a confirmation screen
- If `duplicate: true`, show "Already submitted" instead of a new confirmation

### Idempotency-Key — how to implement in the app

Generate a UUID v4 when the user opens the Add Collection screen and store it in the form state. Send the same UUID if the user retries. Clear and generate a new UUID only after a **successful submission**.

```javascript
// React Native example
import uuid from 'react-native-uuid';

// When screen loads or user starts a new collection:
const idempotencyKey = uuid.v4();  // e.g. "550e8400-e29b-41d4-a716-446655440000"

// On submit:
headers: {
  'Authorization': `Bearer ${accessToken}`,
  'Content-Type': 'application/json',
  'Idempotency-Key': idempotencyKey,
}
```

### Error responses

| Status | Message | Cause |
|---|---|---|
| 400 | `"Idempotency-Key header is required"` | Missing header |
| 400 | `"Idempotency-Key must be a valid UUID"` | Header value not a UUID |
| 400 | `"Amount must be greater than 0"` | amount ≤ 0 |
| 400 | `"Amount must have at most 2 decimal places"` | Too many decimals |
| 400 | `"Payment date must be a valid ISO date (YYYY-MM-DD)"` | Bad date format |
| 400 | `"Customer ID must be a valid UUID"` | Malformed customer_id |
| 400 | `"Account ID must be a valid UUID"` | Malformed account_id |
| 400 | `"Customer is inactive"` | Customer deactivated |
| 400 | `"Account is inactive"` | Account deactivated |
| 401 | `"Missing or invalid Authorization header"` | No token |
| 403 | `"STAFF access required"` | Wrong role |
| 403 | `"Active staff profile not found"` | Staff deactivated mid-session |
| 404 | `"Customer not found"` | customer_id not in DB |
| 404 | `"Account not found for this customer"` | account_id doesn't belong to that customer |

### curl

```bash
curl -X POST http://localhost:5000/api/staff/collections \
  -H "Authorization: Bearer <access_token>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000" \
  -d '{
    "customer_id": "ef6b4cbc-9f22-49db-8434-9d0d87b4302b",
    "account_id": "29edcbfc-584e-4e2e-a4eb-3c79fe311b2e",
    "amount": 1000,
    "payment_date": "2026-12-16"
  }'
```

---

## 9. GET /api/staff/collections

**Screen:** Collection List / History screen  
**Auth required:** Yes — `STAFF` role  
**Scope:** Staff sees **only their own submissions** (`created_by = req.user.id` enforced in the DB query)

### Request

```
GET http://localhost:5000/api/staff/collections
Authorization: Bearer <access_token>
```

**Query params:**

| Param | Type | Default | Valid values |
|---|---|---|---|
| `page` | integer | `1` | ≥ 1 |
| `limit` | integer | `20` | 1–100 |
| `status` | string | — (all) | `PENDING`, `APPROVED`, `REJECTED`, `REVERSED` |

**Example — pending only, page 2:**
```
GET /api/staff/collections?status=PENDING&page=2&limit=10
```

### Success response — `200`

```json
{
  "success": true,
  "message": "Collections fetched successfully",
  "data": {
    "collections": [
      {
        "id": "727a56d2-cf63-4f46-a637-847749fba761",
        "customer": {
          "id": "ef6b4cbc-9f22-49db-8434-9d0d87b4302b",
          "customer_code": "CUST-1234567890",
          "full_name": "John Doe",
          "phone": "9876543210"
        },
        "account": {
          "id": "29edcbfc-584e-4e2e-a4eb-3c79fe311b2e",
          "account_number": "ACC-001",
          "scheme": "MONTHLY",
          "account_name": "Home Loan",
          "collection_amount": 1500.00,
          "frequency": "MONTHLY"
        },
        "amount": 1000,
        "payment_date": "2026-12-16",
        "status": "PENDING",
        "receipt_number": null,
        "submitted_at": "2026-12-09T10:30:00.000Z",
        "approved_at": null,
        "rejected_at": null,
        "reversed_at": null,
        "rejection_reason": null,
        "reversal_reason": null,
        "created_at": "2026-12-09T10:30:00.000Z",
        "updated_at": "2026-12-09T10:30:00.000Z"
      }
    ]
  },
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 15,
    "totalPages": 1
  }
}
```

### Error responses

| Status | Message | Cause |
|---|---|---|
| 400 | `"Status must be APPROVED, PENDING, REJECTED or REVERSED"` | Invalid status value |
| 401 | `"Missing or invalid Authorization header"` | No token |
| 403 | `"STAFF access required"` | Wrong role |

---

## 10. GET /api/staff/collections/:collectionId

**Screen:** Collection Detail screen — tap a collection in the list  
**Auth required:** Yes — `STAFF` role  
**URL param:** `collectionId` (note: internally the route uses `:paymentId`)  
**Scope:** Staff sees only their own collection — a 404 is returned for another staff's collection ID

### Request

```
GET http://localhost:5000/api/staff/collections/727a56d2-cf63-4f46-a637-847749fba761
Authorization: Bearer <access_token>
```

### Success response — `200`

```json
{
  "success": true,
  "message": "Collection details fetched successfully",
  "data": {
    "collection": {
      "id": "727a56d2-cf63-4f46-a637-847749fba761",
      "customer": {
        "id": "ef6b4cbc-9f22-49db-8434-9d0d87b4302b",
        "customer_code": "CUST-1234567890",
        "full_name": "John Doe",
        "phone": "9876543210",
        "alternate_phone": "9876543211",
        "status": "ACTIVE"
      },
      "account": {
        "id": "29edcbfc-584e-4e2e-a4eb-3c79fe311b2e",
        "account_number": "ACC-001",
        "scheme": "MONTHLY",
        "account_name": "Home Loan",
        "collection_amount": 1500.00,
        "frequency": "MONTHLY",
        "start_date": "2026-01-01",
        "maturity_date": "2027-01-01",
        "status": "ACTIVE"
      },
      "amount": 1000,
      "payment_date": "2026-12-16",
      "status": "PENDING",
      "reference_number": "REF-001",
      "receipt_number": null,
      "notes": "Collected at door",
      "submitted_at": "2026-12-09T10:30:00.000Z",
      "approved_at": null,
      "rejected_at": null,
      "reversed_at": null,
      "rejection_reason": null,
      "reversal_reason": null,
      "created_at": "2026-12-09T10:30:00.000Z",
      "updated_at": "2026-12-09T10:30:00.000Z"
    }
  }
}
```

**What to show based on `status`:**
- `PENDING` → show amber badge, no receipt_number yet
- `APPROVED` → show green badge, show `receipt_number`, show `approved_at`
- `REJECTED` → show red badge, show `rejection_reason`, show `rejected_at`
- `REVERSED` → show grey badge, show `reversal_reason`, show `reversed_at`

### Error responses

| Status | Message | Cause |
|---|---|---|
| 400 | `"Payment ID must be a valid UUID"` | Malformed UUID |
| 401 | `"Missing or invalid Authorization header"` | No token |
| 403 | `"STAFF access required"` | Wrong role |
| 404 | `"Collection not found"` | ID not found OR belongs to another staff |

---

## 11. GET /api/admin/staff/:staffId — ACCESS NOTE

```
GET http://localhost:5000/api/admin/staff/d1db2fbb-4c1c-4f32-86a5-ee76876e8cf2
```

**❌ This endpoint requires ADMIN role.** A staff token gets `403 "ADMIN access required"`.

**Use this endpoint for the staff's own profile instead:**

```
GET http://localhost:5000/api/staff/dashboard/summary
Authorization: Bearer <access_token>
```

This returns the logged-in staff's own collection counts and amounts. For the staff's own profile details (name, staff_code), use the data already returned in the **login response** (`data.user`). There is no dedicated `/api/staff/me` endpoint — store the profile from login and use it locally.

---

## 12. Enums and Status Values

### Collection / Payment status

| Value | Meaning |
|---|---|
| `PENDING` | Submitted by staff, waiting for admin approval |
| `APPROVED` | Approved by admin, balance updated |
| `REJECTED` | Rejected by admin — `rejection_reason` is set |
| `REVERSED` | Reversed after approval — `reversal_reason` is set |

### Account status

| Value | Meaning |
|---|---|
| `ACTIVE` | Available for collections |
| `INACTIVE` | Cannot collect on this account |

### Account scheme / frequency

Stored as plain strings in the DB (no backend enum). Common values: `MONTHLY`, `WEEKLY`, `DAILY`, `YEARLY`. Display as-is.

### Profile status

| Value | Meaning |
|---|---|
| `ACTIVE` | Can log in and use the app |
| `INACTIVE` | Account deactivated — login returns 403 |

---

## 13. Screen-by-Screen Integration Flow

### Login screen

1. Send `POST /api/auth/staff/login` with `{ username, password }`
2. On 200: store `session.access_token` and `session.refresh_token` in secure storage
3. Store `data.user` (id, full_name, role, staff_code) in app state
4. Navigate to Home/Dashboard
5. Error messages to show:
   - 401 → "Incorrect username or password"
   - 403 `"Staff account is inactive"` → "Your account is deactivated. Contact admin."
   - 429 → "Too many attempts. Try again in X minutes." (use `retryAfter` from response)

### Customer List screen

1. Call `GET /api/staff/customers?page=1&limit=20`
2. Show `full_name`, `customer_code`, `phone` on each card
3. Search: add `?search=<input>` — searches name, phone, and customer_code
4. Pagination: use `pagination.page`, `pagination.totalPages` for load-more or paging
5. On tap: navigate to Customer Detail with `customer.id`

### Customer Detail screen

1. Call `GET /api/staff/customers/:customerId`
2. Show customer info at the top
3. Show each account in `accounts[]` as a card with:
   - `account_name`, `account_number`, `scheme`
   - `collection_amount` as the standard collection amount
   - `previous_paid` to show payment history total
4. "Add Collection" button per account: pass `customer.id` and `account.id` to the Add Collection screen

### Add Collection screen

**What you need BEFORE calling the API:**

| Field | Where it comes from |
|---|---|
| `customer_id` | `customer.id` from the previous screen |
| `account_id` | `account.id` from the account the user tapped |
| `amount` | User input (pre-fill with `account.collection_amount`) |
| `payment_date` | Date picker (default today) |
| `Idempotency-Key` | UUID generated when this screen opens |

**Rules:**
- `amount`: must be > 0, max 2 decimal places. No upper cap.
- `payment_date`: `YYYY-MM-DD`. Past and future dates both allowed.
- `reference_number` and `notes`: optional, can be shown as optional fields

**On submit:**
1. Generate `Idempotency-Key` UUID if not already set for this form
2. Call `POST /api/staff/collections`
3. On 201: show "Collection submitted! Pending approval." with the collection ID
4. On 200 with `duplicate: true`: show "Already submitted"
5. Store the returned `payment.id` to navigate to the detail screen later

### Collection List screen

1. Call `GET /api/staff/collections?page=1&limit=20`
2. Filter tab: pass `?status=PENDING|APPROVED|REJECTED|REVERSED`
3. Show on each card: `customer.full_name`, `amount`, `payment_date`, `status` badge
4. On tap: navigate to Collection Detail with `collection.id`

### Collection Detail screen

1. Call `GET /api/staff/collections/:collectionId`
2. Show all fields from the response
3. Status-based UI:
   - PENDING → "Awaiting approval"
   - APPROVED → show receipt number, approved date
   - REJECTED → show rejection reason
   - REVERSED → show reversal reason

---

## 14. Token Refresh Logic (App Code)

```javascript
// Pseudocode — applies to React Native and Flutter

async function apiCall(url, options) {
  options.headers['Authorization'] = `Bearer ${getStoredAccessToken()}`;
  
  let response = await fetch(url, options);
  
  // Token expired — try refresh once
  if (response.status === 401) {
    const refreshed = await tryRefresh();
    if (!refreshed) {
      // Refresh failed — go to login screen
      navigateToLogin();
      return;
    }
    // Retry the original call with the new token
    options.headers['Authorization'] = `Bearer ${getStoredAccessToken()}`;
    response = await fetch(url, options);
  }
  
  return response;
}

async function tryRefresh() {
  // NOTE: See Section 17 for the refresh-via-body fix.
  // Until that fix is applied, re-login is the mobile workaround.
  try {
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include', // sends the refresh_token cookie (web only)
    });
    if (!res.ok) return false;
    const json = await res.json();
    storeAccessToken(json.session.access_token);
    storeRefreshToken(json.session.refresh_token);
    return true;
  } catch {
    return false;
  }
}
```

**When to refresh proactively:** Schedule a refresh 5 minutes before expiry using `data.expires_in` from the login response.

---

## 15. Rate Limits

| Limiter | Applies to | Limit | Window |
|---|---|---|---|
| `loginRateLimit` | All `/api/auth/*/login` routes | 5 requests | 15 minutes per IP |
| `apiRateLimit` | All `/api/*` routes | 100 requests | 1 minute per IP |

On limit exceeded: **HTTP 429** with:
```json
{
  "success": false,
  "message": "Too many login attempts. Please try again after 15 minutes.",
  "retryAfter": 843
}
```

The `retryAfter` value is in seconds. Show a countdown or display the time.

---

## 16. CORS and Cookie Notes for Mobile

**CORS:** The backend allows origins listed in `CLIENT_URLS` env var (comma-separated). No wildcard — explicit origins only. The `Idempotency-Key` header is in `allowedHeaders`, so it won't be blocked by preflight.

**For React Native / Flutter:** CORS does not apply to native HTTP clients (only browsers). Your app can call any origin freely. You only need to handle cookies if you use a WebView.

**Cookie path note:** The `refresh_token` cookie has `path: '/api/auth'`. Browsers only send it on requests to `/api/auth/*`. On a native app, this doesn't matter since you're using the token from the response body.

---

## 17. Bugs and Issues Found

### Bug 1 — Token refresh is cookie-only (mobile cannot refresh without re-login)

**File:** `src/controllers/auth.controller.js` — `refreshSession` function  
**Problem:** `refreshSession` reads the refresh token from `req.cookies.refresh_token` only. A native mobile app that sends tokens via the `Authorization` header cannot refresh its session.  
**Current workaround:** Store the user's credentials and re-login when the access token expires, OR use the `session.refresh_token` from the login response body and add it to a body-based refresh call.

**Minimal fix (add body fallback):**
```diff
// auth.controller.js — refreshSession
- const refreshToken = req.cookies?.refresh_token;
+ const refreshToken =
+   req.cookies?.refresh_token ||
+   req.body?.refresh_token ||
+   (req.headers.authorization?.startsWith("Bearer ")
+     ? req.headers.authorization.split(" ")[1]
+     : null);
```

The app would then call:
```
POST /api/auth/refresh
Content-Type: application/json
{ "refresh_token": "<stored_refresh_token>" }
```

> ⚠️ **This fix changes the refresh contract.** Tell me and I will apply it and show the diff.

### Bug 2 — No staff self-profile endpoint

**Problem:** There is no `GET /api/staff/me` or `GET /api/staff/profile`. The staff member's profile is only available in the login response.  
**Impact:** If the app needs to reload profile data (after app restart, session restore), it must re-login or store the profile locally.  
**Workaround:** Store `data.user` from the login response in secure storage alongside the token.

### Bug 3 — `/api/staff/collections/:collectionId` URL param mismatch

**File:** `src/routes/staff.routes.js`, `src/controllers/staff.controller.js`  
**Problem:** The route is defined as `/:paymentId` and the controller reads `req.params.paymentId`. The integration guide you requested uses `collectionId` in the URL description. The actual URL param name is `paymentId` — but this is transparent to the API caller since the param name is internal to the route.  
**Impact:** None on the HTTP call. `GET /api/staff/collections/727a56d2-...` works correctly.

---

## 18. Postman Collection JSON

Save this as `HisaabSaathi-Staff-Mobile.postman_collection.json` and import into Postman.

```json
{
  "info": {
    "name": "HisaabSaathi Staff Mobile API",
    "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
  },
  "variable": [
    { "key": "baseUrl",      "value": "http://localhost:5000" },
    { "key": "token",        "value": "" },
    { "key": "refreshToken", "value": "" },
    { "key": "customerId",   "value": "ef6b4cbc-9f22-49db-8434-9d0d87b4302b" },
    { "key": "accountId",    "value": "29edcbfc-584e-4e2e-a4eb-3c79fe311b2e" },
    { "key": "collectionId", "value": "727a56d2-cf63-4f46-a637-847749fba761" }
  ],
  "item": [
    {
      "name": "1. Staff Login",
      "request": {
        "method": "POST",
        "url": "{{baseUrl}}/api/auth/staff/login",
        "header": [{ "key": "Content-Type", "value": "application/json" }],
        "body": {
          "mode": "raw",
          "raw": "{\n  \"username\": \"test.01\",\n  \"password\": \"test@123\"\n}"
        }
      },
      "event": [{
        "listen": "test",
        "script": {
          "exec": [
            "var json = pm.response.json();",
            "if (json.session) {",
            "  pm.environment.set('token', json.session.access_token);",
            "  pm.environment.set('refreshToken', json.session.refresh_token);",
            "}",
            "pm.test('Login 200', () => pm.response.to.have.status(200));",
            "pm.test('Has access_token', () => pm.expect(json.session.access_token).to.be.a('string'));"
          ]
        }
      }]
    },
    {
      "name": "2. Refresh Token",
      "request": {
        "method": "POST",
        "url": "{{baseUrl}}/api/auth/refresh",
        "header": []
      },
      "event": [{
        "listen": "test",
        "script": {
          "exec": [
            "var json = pm.response.json();",
            "if (json.session) {",
            "  pm.environment.set('token', json.session.access_token);",
            "  pm.environment.set('refreshToken', json.session.refresh_token);",
            "}"
          ]
        }
      }]
    },
    {
      "name": "3. Logout",
      "request": {
        "method": "POST",
        "url": "{{baseUrl}}/api/auth/logout",
        "header": [{ "key": "Authorization", "value": "Bearer {{token}}" }]
      }
    },
    {
      "name": "4. List Customers",
      "request": {
        "method": "GET",
        "url": {
          "raw": "{{baseUrl}}/api/staff/customers?page=1&limit=20",
          "query": [
            { "key": "page",   "value": "1" },
            { "key": "limit",  "value": "20" },
            { "key": "search", "value": "", "disabled": true }
          ]
        },
        "header": [{ "key": "Authorization", "value": "Bearer {{token}}" }]
      }
    },
    {
      "name": "5. Customer Detail",
      "request": {
        "method": "GET",
        "url": "{{baseUrl}}/api/staff/customers/{{customerId}}",
        "header": [{ "key": "Authorization", "value": "Bearer {{token}}" }]
      }
    },
    {
      "name": "6. Submit Collection",
      "request": {
        "method": "POST",
        "url": "{{baseUrl}}/api/staff/collections",
        "header": [
          { "key": "Authorization",    "value": "Bearer {{token}}" },
          { "key": "Content-Type",     "value": "application/json" },
          { "key": "Idempotency-Key",  "value": "{{$guid}}" }
        ],
        "body": {
          "mode": "raw",
          "raw": "{\n  \"customer_id\": \"{{customerId}}\",\n  \"account_id\": \"{{accountId}}\",\n  \"amount\": 1000,\n  \"payment_date\": \"2026-12-16\"\n}"
        }
      },
      "event": [{
        "listen": "test",
        "script": {
          "exec": [
            "var json = pm.response.json();",
            "if (json.data && json.data.payment) {",
            "  pm.environment.set('collectionId', json.data.payment.id);",
            "}",
            "pm.test('Status 200 or 201', () => pm.expect(pm.response.code).to.be.oneOf([200, 201]));"
          ]
        }
      }]
    },
    {
      "name": "7. List My Collections",
      "request": {
        "method": "GET",
        "url": {
          "raw": "{{baseUrl}}/api/staff/collections?page=1&limit=20",
          "query": [
            { "key": "page",   "value": "1" },
            { "key": "limit",  "value": "20" },
            { "key": "status", "value": "PENDING", "disabled": true }
          ]
        },
        "header": [{ "key": "Authorization", "value": "Bearer {{token}}" }]
      }
    },
    {
      "name": "8. Collection Detail",
      "request": {
        "method": "GET",
        "url": "{{baseUrl}}/api/staff/collections/{{collectionId}}",
        "header": [{ "key": "Authorization", "value": "Bearer {{token}}" }]
      }
    },
    {
      "name": "9. Staff Dashboard Summary",
      "request": {
        "method": "GET",
        "url": "{{baseUrl}}/api/staff/dashboard/summary",
        "header": [{ "key": "Authorization", "value": "Bearer {{token}}" }]
      }
    },
    {
      "name": "NEGATIVE: No token → 401",
      "request": {
        "method": "GET",
        "url": "{{baseUrl}}/api/staff/customers",
        "header": []
      },
      "event": [{
        "listen": "test",
        "script": {
          "exec": ["pm.test('Expect 401', () => pm.response.to.have.status(401));"]
        }
      }]
    },
    {
      "name": "NEGATIVE: Missing Idempotency-Key → 400",
      "request": {
        "method": "POST",
        "url": "{{baseUrl}}/api/staff/collections",
        "header": [
          { "key": "Authorization", "value": "Bearer {{token}}" },
          { "key": "Content-Type",  "value": "application/json" }
        ],
        "body": {
          "mode": "raw",
          "raw": "{\n  \"customer_id\": \"{{customerId}}\",\n  \"account_id\": \"{{accountId}}\",\n  \"amount\": 1000,\n  \"payment_date\": \"2026-12-16\"\n}"
        }
      },
      "event": [{
        "listen": "test",
        "script": {
          "exec": ["pm.test('Expect 400', () => pm.response.to.have.status(400));"]
        }
      }]
    },
    {
      "name": "NEGATIVE: Invalid amount → 400",
      "request": {
        "method": "POST",
        "url": "{{baseUrl}}/api/staff/collections",
        "header": [
          { "key": "Authorization",   "value": "Bearer {{token}}" },
          { "key": "Content-Type",    "value": "application/json" },
          { "key": "Idempotency-Key", "value": "{{$guid}}" }
        ],
        "body": {
          "mode": "raw",
          "raw": "{\n  \"customer_id\": \"{{customerId}}\",\n  \"account_id\": \"{{accountId}}\",\n  \"amount\": -50,\n  \"payment_date\": \"2026-12-16\"\n}"
        }
      },
      "event": [{
        "listen": "test",
        "script": {
          "exec": ["pm.test('Expect 400', () => pm.response.to.have.status(400));"]
        }
      }]
    }
  ]
}
```

---

*Generated from source code reading — `src/routes/staff.routes.js`, `src/routes/auth.routes.js`, `src/controllers/auth.controller.js`, `src/controllers/staff.controller.js`, `src/services/staff.service.js`, `src/middleware/auth.middleware.js`, `src/middleware/role.middleware.js`, `src/middleware/rate-limit.middleware.js`, `src/validators/auth.validator.js`, `src/validators/payment.validator.js`, `src/validators/admin.validator.js`, `src/app.js`*

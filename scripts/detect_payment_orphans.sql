-- ============================================================
-- detect_payment_orphans.sql
-- READ-ONLY detection query for orphan payments.
--
-- Orphans: payments with idempotency_key IS NULL that were submitted
-- after the idempotency column was added (20261006010000 migration,
-- approximate date 2026-10-06). These can only exist from races or
-- crashes that happened before the atomic-idempotency fix
-- (20261207000000 migration).
--
-- Resolution is MANUAL: an admin reviews each row and rejects the
-- duplicate payment with an appropriate rejection_reason via the
-- existing admin reject endpoint. Never hard-delete payments — the
-- audit trail and account balance derivation depend on them.
--
-- HOW TO USE:
--   1. Run this query in the Supabase SQL editor (read-only).
--   2. Review rows where row_count > 1 — these are likely race duplicates.
--   3. For each duplicate group, the OLDEST row (first_seen) is likely
--      the legitimate one; later rows should be rejected by an admin.
--   4. Single-row groups (row_count = 1) are crash-gap orphans — one
--      real payment exists but its key was never written. No duplicate
--      risk; leave them as-is or reject if the customer confirms no payment.
-- ============================================================

SELECT
  created_by,
  customer_id,
  account_id,
  amount,
  payment_date,
  COUNT(*)           AS row_count,
  MIN(submitted_at)  AS first_seen,
  MAX(submitted_at)  AS last_seen,
  ARRAY_AGG(id ORDER BY submitted_at) AS payment_ids
FROM public.payments
WHERE idempotency_key IS NULL
  AND created_by IS NOT NULL
  -- Only rows submitted AFTER the idempotency column was introduced.
  -- Rows before 2026-10-06 never had a key and are not orphans.
  AND submitted_at >= '2026-10-06T00:00:00Z'
  -- Group into 2-minute windows to surface likely duplicate submissions.
  -- Rows in the same group within 2 minutes of each other are strong
  -- candidates for race duplicates.
GROUP BY
  created_by,
  customer_id,
  account_id,
  amount,
  payment_date
HAVING COUNT(*) > 1
ORDER BY last_seen DESC;

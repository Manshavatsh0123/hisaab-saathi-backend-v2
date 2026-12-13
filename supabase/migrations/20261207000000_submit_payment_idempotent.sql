-- ============================================================
-- HisaabSaathi
-- Migration: Atomic idempotency for submit_payment
--
-- Problem: the old 7-param submit_payment inserted the payment row
-- and returned its id; the Node service then ran a separate UPDATE to
-- attach the idempotency key. That two-step design had a race window
-- (P1) and a crash-gap (P2) where two rows could exist for the same key.
--
-- Fix: drop the old overload, create an 8-param version that writes
-- idempotency_key in the same INSERT via ON CONFLICT DO NOTHING.
-- The function returns NULL when the conflict fires (duplicate key);
-- the caller detects NULL and handles the duplicate path.
--
-- Safety:
--   - DROP FUNCTION IF EXISTS removes only the old 7-param overload.
--     The partial unique index (idempotency_key IS NOT NULL) already
--     exists and is NOT modified here.
--   - The new 8th param has DEFAULT NULL, so callers that pass 7
--     named args (admin direct-collection path) continue to work.
--   - Re-runnable: CREATE OR REPLACE on the 8-param version is safe
--     to run again. The DROP targets the exact old signature.
--
-- Rollback: see 20261207000000_submit_payment_idempotent_rollback.sql
-- ============================================================

-- Step 1: Ensure the partial unique index exists (idempotent).
CREATE UNIQUE INDEX IF NOT EXISTS payments_idempotency_key_unique
  ON public.payments (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Step 2: Drop the old 7-param overload to prevent PGRST203 ambiguity.
-- This is safe: the only caller (staff.service.js) is updated in the
-- same deploy to pass 8 named args.
DROP FUNCTION IF EXISTS public.submit_payment(
  UUID,
  UUID,
  NUMERIC,
  DATE,
  UUID,
  VARCHAR(100),
  TEXT
);

-- Step 3: Create the 8-param atomic version.
-- ON CONFLICT targets the partial index predicate exactly.
-- Returns the new payment id on insert, NULL when DO NOTHING fires.
CREATE OR REPLACE FUNCTION public.submit_payment(
  p_customer_id      UUID,
  p_account_id       UUID,
  p_amount           NUMERIC(12,2),
  p_payment_date     DATE,
  p_created_by       UUID,
  p_reference_number VARCHAR(100) DEFAULT NULL,
  p_notes            TEXT         DEFAULT NULL,
  p_idempotency_key  VARCHAR(100) DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment_id UUID;
  v_role       public.user_role;
BEGIN
  -- Role check (unchanged from original)
  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = p_created_by;

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Invalid staff user';
  END IF;

  IF v_role NOT IN ('STAFF', 'ADMIN') THEN
    RAISE EXCEPTION 'Only STAFF or ADMIN can submit payments';
  END IF;

  -- Atomic insert: idempotency_key is written in the SAME statement as
  -- the payment row. ON CONFLICT DO NOTHING means the second concurrent
  -- request inserts nothing and v_payment_id stays NULL.
  -- The partial index predicate (WHERE idempotency_key IS NOT NULL)
  -- is matched exactly, so NULL keys do not conflict with each other.
  INSERT INTO public.payments (
    customer_id,
    account_id,
    amount,
    payment_date,
    reference_number,
    status,
    created_by,
    submitted_at,
    notes,
    idempotency_key
  )
  VALUES (
    p_customer_id,
    p_account_id,
    p_amount,
    p_payment_date,
    p_reference_number,
    'PENDING',
    p_created_by,
    NOW(),
    p_notes,
    p_idempotency_key
  )
  ON CONFLICT (idempotency_key)
  WHERE idempotency_key IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_payment_id;

  -- NULL means DO NOTHING fired; caller must handle the duplicate.
  RETURN v_payment_id;
END;
$$;

-- Step 4: Permissions (unchanged from original migration).
REVOKE ALL ON FUNCTION public.submit_payment(
  UUID, UUID, NUMERIC, DATE, UUID, VARCHAR(100), TEXT, VARCHAR(100)
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.submit_payment(
  UUID, UUID, NUMERIC, DATE, UUID, VARCHAR(100), TEXT, VARCHAR(100)
) TO service_role;

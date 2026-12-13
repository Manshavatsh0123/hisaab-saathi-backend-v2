-- ============================================================
-- Rollback for 20261207000000_submit_payment_idempotent.sql
--
-- Drops the 8-param version and restores the original 7-param
-- submit_payment. After running this, also revert staff.service.js
-- to the previous version (before the atomic-idempotency change).
--
-- NOTE: The partial unique index (payments_idempotency_key_unique)
-- was created by an earlier migration (20261006010000) and is NOT
-- dropped here. Rolling back the function does not remove it.
-- ============================================================

-- Drop the 8-param version introduced by this migration.
DROP FUNCTION IF EXISTS public.submit_payment(
  UUID, UUID, NUMERIC, DATE, UUID, VARCHAR(100), TEXT, VARCHAR(100)
);

-- Restore the original 7-param overload.
CREATE OR REPLACE FUNCTION public.submit_payment(
  p_customer_id      UUID,
  p_account_id       UUID,
  p_amount           NUMERIC(12,2),
  p_payment_date     DATE,
  p_created_by       UUID,
  p_reference_number VARCHAR(100) DEFAULT NULL,
  p_notes            TEXT         DEFAULT NULL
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
  SELECT role INTO v_role FROM public.profiles WHERE id = p_created_by;

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Invalid staff user';
  END IF;

  IF v_role NOT IN ('STAFF', 'ADMIN') THEN
    RAISE EXCEPTION 'Only STAFF or ADMIN can submit payments';
  END IF;

  INSERT INTO public.payments (
    customer_id,
    account_id,
    amount,
    payment_date,
    reference_number,
    status,
    created_by,
    submitted_at,
    notes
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
    p_notes
  )
  RETURNING id INTO v_payment_id;

  RETURN v_payment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_payment(
  UUID, UUID, NUMERIC, DATE, UUID, VARCHAR(100), TEXT
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.submit_payment(
  UUID, UUID, NUMERIC, DATE, UUID, VARCHAR(100), TEXT
) TO service_role;

-- ============================================================
-- HisaabSaathi
-- Migration: Create reverse_payment function
--
-- This function was added directly to the live DB before migration
-- tracking was in place. This file documents and replays the change
-- using CREATE OR REPLACE so it is idempotent.
--
-- Only ADMIN can reverse a payment. Only APPROVED payments can be
-- reversed. The status transitions to REVERSED. No balance column
-- exists on customer_accounts — balance is derived at query time
-- by summing APPROVED payments and subtracting REVERSED ones.
-- ============================================================

CREATE OR REPLACE FUNCTION public.reverse_payment(
  p_payment_id      UUID,
  p_reversed_by     UUID,
  p_reversal_reason TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role       public.user_role;
  v_payment_id UUID;
BEGIN

  -- Check actor role
  SELECT role
  INTO v_role
  FROM public.profiles
  WHERE id = p_reversed_by;

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Invalid user';
  END IF;

  IF v_role <> 'ADMIN' THEN
    RAISE EXCEPTION 'Only ADMIN can reverse payments';
  END IF;

  IF p_reversal_reason IS NULL
     OR LENGTH(TRIM(p_reversal_reason)) = 0 THEN
    RAISE EXCEPTION 'Reversal reason is required';
  END IF;

  -- Update only APPROVED payments
  UPDATE public.payments
  SET
    status         = 'REVERSED',
    reversed_by    = p_reversed_by,
    reversed_at    = NOW(),
    reversal_reason = TRIM(p_reversal_reason),
    updated_at     = NOW()
  WHERE id = p_payment_id
    AND status = 'APPROVED'
  RETURNING id INTO v_payment_id;

  IF v_payment_id IS NULL THEN
    RAISE EXCEPTION 'Payment not found or is not APPROVED';
  END IF;

  RETURN v_payment_id;

END;
$$;

-- ── Permissions ────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.reverse_payment(UUID, UUID, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.reverse_payment(UUID, UUID, TEXT) TO service_role;

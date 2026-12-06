-- migration: create get_payment_summary RPC
-- Purpose:  Replaces full payments table scan in getDashboardSummary with
--           a server-side aggregate. Eliminates the N-row transfer to Node.js.
--
-- Returns one row per payment status:
--   status        TEXT         -- PENDING | APPROVED | REJECTED | REVERSED
--   total_amount  NUMERIC      -- sum of amount for this status
--   today_amount  NUMERIC      -- sum of amount for this status AND payment_date = p_today

CREATE OR REPLACE FUNCTION get_payment_summary(p_today DATE)
RETURNS TABLE (
  status        TEXT,
  total_amount  NUMERIC,
  today_amount  NUMERIC
)
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT
    status::TEXT,
    COALESCE(SUM(amount), 0)                                      AS total_amount,
    COALESCE(SUM(CASE WHEN payment_date = p_today THEN amount ELSE 0 END), 0) AS today_amount
  FROM payments
  GROUP BY status;
$$;

-- Allow the service-role key (used by the backend) to call this function.
GRANT EXECUTE ON FUNCTION get_payment_summary(DATE) TO service_role;

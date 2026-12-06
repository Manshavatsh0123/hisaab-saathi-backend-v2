-- migration: create get_dashboard_summary RPC
-- Purpose: replace 4 separate network round trips with one.
--
-- Before: Promise.all(customers COUNT, staff COUNT, accounts COUNT, get_payment_summary RPC)
--         = 4 PostgREST round trips over a single HTTP/2 connection → ~1150ms avg
--         (parallel requests queue on the same connection, causing head-of-line blocking)
--
-- After:  Single RPC → 1 round trip → ~90ms avg
--
-- Returns a single JSON object with all summary fields.

CREATE OR REPLACE FUNCTION get_dashboard_summary(p_today DATE)
RETURNS JSON
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT json_build_object(
    'total_customers', (SELECT COUNT(*) FROM customers),
    'total_staff',     (SELECT COUNT(*) FROM staff),
    'total_accounts',  (SELECT COUNT(*) FROM customer_accounts),
    'approved_amount', COALESCE((SELECT SUM(amount) FROM payments WHERE status = 'APPROVED'), 0),
    'pending_amount',  COALESCE((SELECT SUM(amount) FROM payments WHERE status = 'PENDING'),  0),
    'rejected_amount', COALESCE((SELECT SUM(amount) FROM payments WHERE status = 'REJECTED'), 0),
    'reversed_amount', COALESCE((SELECT SUM(amount) FROM payments WHERE status = 'REVERSED'), 0),
    'today_approved',  COALESCE((SELECT SUM(amount) FROM payments WHERE status = 'APPROVED' AND payment_date = p_today), 0)
  );
$$;

-- Only the backend service_role key may call this function.
REVOKE ALL ON FUNCTION get_dashboard_summary(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_dashboard_summary(DATE) TO service_role;

-- migration: indexes for customer-portal and staff-portal queries
-- Used by:
--   customer account payments (WHERE account_id, ORDER BY payment_date DESC)
--   customer dashboard summary + payment details (WHERE customer_id)
--   staff collections list / recent / dashboard (WHERE created_by, ORDER BY created_at DESC)

-- Customer portal: payment history for one account
CREATE INDEX IF NOT EXISTS idx_payments_account_date
  ON payments(account_id, payment_date DESC);

-- Customer portal: all payments by customer (summary, ownership checks)
CREATE INDEX IF NOT EXISTS idx_payments_customer_id
  ON payments(customer_id);

-- Staff portal: own submissions feed (list + recent + dashboard)
CREATE INDEX IF NOT EXISTS idx_payments_created_by_created
  ON payments(created_by, created_at DESC);

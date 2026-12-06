-- migration: add performance indexes
-- These indexes are used by:
--   get_payment_summary RPC         → payments(status)
--   getAdminCollections filter      → payments(status), payments(created_at)
--   getDashboardSummary today calc  → payments(payment_date, status)
--   notifications list              → notifications(created_at)
--   notifications by recipient      → notifications(recipient_id, created_at)

-- Payments: status filter (WHERE status = ?)
CREATE INDEX IF NOT EXISTS idx_payments_status
  ON payments(status);

-- Payments: date + status composite (today's total)
CREATE INDEX IF NOT EXISTS idx_payments_payment_date_status
  ON payments(payment_date, status);

-- Payments: created_at DESC for recent-collections list
CREATE INDEX IF NOT EXISTS idx_payments_created_at_desc
  ON payments(created_at DESC);

-- Notifications: recipient feed (staff/customer notification inbox)
CREATE INDEX IF NOT EXISTS idx_notifications_recipient_created
  ON notifications(recipient_id, created_at DESC);

-- Profiles: username lookup (customer login)
-- username is already unique but may not have an explicit index on all plans
CREATE INDEX IF NOT EXISTS idx_profiles_username
  ON profiles(username);

-- Customers: user_id lookup (used in auth and many service joins)
CREATE INDEX IF NOT EXISTS idx_customers_user_id
  ON customers(user_id);

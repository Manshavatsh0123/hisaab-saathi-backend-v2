-- migration: indexes for optimised listStaff and getStaffDetails queries

-- listStaff now queries profiles WHERE role = 'STAFF' (optionally + status)
-- and orders by created_at. This index covers both the filter and the sort.
CREATE INDEX IF NOT EXISTS idx_profiles_role_status_created
  ON profiles(role, status, created_at DESC);

-- staff.user_id is the FK used in both listStaff (IN) and getStaffDetails join.
CREATE INDEX IF NOT EXISTS idx_staff_user_id
  ON staff(user_id);

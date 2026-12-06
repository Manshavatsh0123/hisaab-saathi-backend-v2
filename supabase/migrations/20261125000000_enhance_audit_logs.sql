-- ============================================================
-- HisaabSaathi
-- Migration: Enhance audit_logs table
-- Adds actor_role, metadata, and performance index.
-- Safe to run after the original create_audit_logs migration.
-- ============================================================

-- Add actor_role so queries don't need a join to profiles
ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS actor_role TEXT;

-- Add freeform metadata (JSON) for before/after snapshots,
-- safe context values, and other action-specific details.
-- Replaces the separate old_data / new_data pattern with one
-- flexible column so the schema stays stable as new actions
-- are added.
ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS metadata JSONB;

-- Drop old_data / new_data only if they were added in a
-- previous migration run; keep them if the column doesn't exist
-- (the IF EXISTS guard makes this idempotent).
-- NOTE: we keep old_data/new_data to preserve any existing rows.
-- New code writes to metadata only.

-- Index: most queries filter by actor_id, entity_type, or created_at
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_id
  ON public.audit_logs (actor_id);

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity_type_entity_id
  ON public.audit_logs (entity_type, entity_id);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
  ON public.audit_logs (created_at DESC);

-- ============================================================
-- Row-Level Security
-- ============================================================

-- Enable RLS on the table so direct PostgREST/anon access is blocked.
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Only the service_role (backend) can insert/select.
-- No policy is created for authenticated/anon roles, so they
-- are denied by default when RLS is enabled.
-- The backend uses the service_role key (SUPABASE_SECRET_KEY)
-- which bypasses RLS — this is intentional.

-- ============================================================
-- Restrict direct table modification
-- ============================================================

-- Prevent authenticated users from inserting, updating, or
-- deleting audit rows directly through the PostgREST API.
REVOKE INSERT, UPDATE, DELETE ON public.audit_logs FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.audit_logs FROM anon;

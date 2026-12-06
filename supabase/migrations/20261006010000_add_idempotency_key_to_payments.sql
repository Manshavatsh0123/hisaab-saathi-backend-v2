-- ============================================================
-- HisaabSaathi
-- Migration: Add idempotency_key to payments
--
-- This column was added directly to the live DB before migration
-- tracking was in place. This file documents and replays the change
-- idempotently so the migration history is complete.
--
-- The column prevents duplicate payment submissions when a client
-- retries a request. Both Admin (direct APPROVED insert) and Staff
-- (PENDING via RPC then UPDATE) write their idempotency key here.
-- A unique sparse index means NULL keys are not constrained — only
-- rows with a key are deduplicated.
-- ============================================================

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(100);

-- Unique constraint: a key can only appear once (NULL rows are excluded
-- from uniqueness checks by Postgres, so un-keyed rows are allowed freely).
CREATE UNIQUE INDEX IF NOT EXISTS payments_idempotency_key_unique
  ON public.payments (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

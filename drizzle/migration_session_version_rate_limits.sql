-- =============================================================================
-- Migration: session revocation (users.session_version) and rate limiting
--
-- Run BEFORE deploying the code that uses it. Existing sessions stay valid:
-- they carry no version, which counts as 0.
-- =============================================================================

-- Bumped on every password change; sessions issued for an older version die.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;

-- Fixed-window attempt counters. Keys are "<rule>:<sha256 of the subject>".
CREATE TABLE IF NOT EXISTS public.rate_limits (
  key        TEXT PRIMARY KEY,
  count      INTEGER NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_expires_at
  ON public.rate_limits(expires_at);

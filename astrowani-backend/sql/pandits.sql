-- Pandit accounts, and pandits assigned to puja bookings (the pandit iPhone app).
--
-- APPLIED to production 2026-12-22 (owner's go-ahead), as Supabase migration
-- "pandits". Verified after: RLS on, zero grants to anon/authenticated, the four
-- puja_bookings columns present, and scripts/panditRoutesCheck.js 23/23 on the
-- "migration applied" path. (Before it was applied, every /api/pandit/* route
-- answered 503 NOT_LIVE.)
--
-- MODEL: a pandit signs in with their mobile number (OTP) and registers. The
-- account starts 'pending'; the team approves it from the admin. The team still
-- assigns every booking (as today), but now to a pandit ACCOUNT, and the pandit
-- then accepts it (fixing the date, time and price with the customer) or declines
-- it, and marks it done after the puja. See src/panditRoutes.js.
--
-- Written only by the backend with the service-role client. RLS on, no policies,
-- no grants: anon and authenticated keep ZERO privileges in public (CLAUDE.md CT/CU).
-- Idempotent: safe to re-run.

CREATE TABLE IF NOT EXISTS public.pandits (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone            text NOT NULL UNIQUE,                 -- canonical 10 digits; 'deleted-<id>' once deleted
  name             text NOT NULL,
  city_slug        text,
  city_name        text,
  languages        text[] NOT NULL DEFAULT '{}',
  pujas            text[] NOT NULL DEFAULT '{}',         -- catalogue slugs the pandit performs
  experience_years integer CHECK (experience_years BETWEEN 0 AND 80),
  about            text,
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'approved', 'rejected', 'suspended')),
  is_available     boolean NOT NULL DEFAULT true,          -- "taking new pujas" switch in the app
  admin_notes      text,
  deleted_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pandits_status_city_idx ON public.pandits (status, city_slug);

ALTER TABLE public.puja_bookings
  ADD COLUMN IF NOT EXISTS pandit_id           uuid REFERENCES public.pandits(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS pandit_accepted_at  timestamptz,
  ADD COLUMN IF NOT EXISTS pandit_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS muhurat_time        text;      -- e.g. "10:30 am", set by the pandit on accept

CREATE INDEX IF NOT EXISTS puja_bookings_pandit_idx ON public.puja_bookings (pandit_id, status);

ALTER TABLE public.pandits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pandits FROM anon, authenticated;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND table_name = 'pandits' AND grantee IN ('anon', 'authenticated')
  ) THEN
    RAISE EXCEPTION 'pandits: anon/authenticated still hold privileges';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'puja_bookings' AND column_name = 'pandit_id'
  ) THEN
    RAISE EXCEPTION 'puja_bookings.pandit_id missing';
  END IF;
END $$;

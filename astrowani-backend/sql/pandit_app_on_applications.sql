-- The pandit app runs on Pandit Applications (owner, 2026-12-22).
--
-- A pandit is a row in pandit_applications (sql/pandit_applications.sql); status
-- 'approved' is what lets them into the pandit app (src/panditRoutes.js). This
-- REPLACES the separate `pandits` table from sql/pandits.sql (applied earlier the
-- same day, never used: 0 rows, 0 bookings linked), so there is one pandit list,
-- reviewed in one place (Admin -> Pandit Applications).
--
--   puja_bookings.pandit_id   now points at pandit_applications(id)
--   puja_bookings.pandit_accepted_at / pandit_completed_at / muhurat_time   kept
--   pandit_applications.is_available   the app's "taking new pujas" switch
--   public.pandits            dropped (empty)
--
-- Service role only, as before: no grants to anon/authenticated anywhere.
-- Idempotent: safe to re-run.

ALTER TABLE public.puja_bookings
  ADD COLUMN IF NOT EXISTS pandit_id           uuid,
  ADD COLUMN IF NOT EXISTS pandit_accepted_at  timestamptz,
  ADD COLUMN IF NOT EXISTS pandit_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS muhurat_time        text;

ALTER TABLE public.puja_bookings DROP CONSTRAINT IF EXISTS puja_bookings_pandit_id_fkey;
-- Any link to the old table would be meaningless now (there are none: checked 0).
UPDATE public.puja_bookings SET pandit_id = NULL
  WHERE pandit_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.pandit_applications a WHERE a.id = puja_bookings.pandit_id);
ALTER TABLE public.puja_bookings
  ADD CONSTRAINT puja_bookings_pandit_id_fkey
  FOREIGN KEY (pandit_id) REFERENCES public.pandit_applications(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS puja_bookings_pandit_idx ON public.puja_bookings (pandit_id, status);

ALTER TABLE public.pandit_applications
  ADD COLUMN IF NOT EXISTS is_available boolean NOT NULL DEFAULT true;

DROP TABLE IF EXISTS public.pandits;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid = c.confrelid
    WHERE c.conname = 'puja_bookings_pandit_id_fkey' AND t.relname = 'pandit_applications'
  ) THEN
    RAISE EXCEPTION 'puja_bookings.pandit_id does not point at pandit_applications';
  END IF;
  IF to_regclass('public.pandits') IS NOT NULL THEN
    RAISE EXCEPTION 'public.pandits still exists';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND table_name = 'pandit_applications'
      AND grantee IN ('anon', 'authenticated') AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE')
  ) THEN
    RAISE EXCEPTION 'pandit_applications: anon/authenticated hold write privileges';
  END IF;
END $$;

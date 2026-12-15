-- Puja analytics: where each booking came from, and when it moved through each status.
--
-- Read by src/pujaAnalyticsRoutes.js (Admin -> Puja Analytics: Website / App).
--
-- 1. Attribution, written once when the booking is made (src/pujaBookingRoutes.js):
--    the campaign tags and the first page of the visitor's FIRST visit, kept by the
--    website in localStorage (aw/puja-attribution.js). First visit, not this visit,
--    because a puja is rarely booked the day somebody first lands: the ad that brought
--    them is the one that earned the booking.
-- 2. Status times, stamped by a trigger whenever status changes, so "how long until the
--    team confirmed" is measurable. A trigger rather than the admin route, so every
--    writer is covered.
-- 3. source is 'website' or 'app' and nothing else, on bookings and on the city
--    waitlist alike: the admin keeps the two apart.
--
-- APPLIED 2026-12-15.

ALTER TABLE public.puja_bookings
  ADD COLUMN IF NOT EXISTS utm_source      text CHECK (char_length(utm_source) <= 100),
  ADD COLUMN IF NOT EXISTS utm_medium      text CHECK (char_length(utm_medium) <= 100),
  ADD COLUMN IF NOT EXISTS utm_campaign    text CHECK (char_length(utm_campaign) <= 100),
  ADD COLUMN IF NOT EXISTS utm_content     text CHECK (char_length(utm_content) <= 100),
  ADD COLUMN IF NOT EXISTS utm_term        text CHECK (char_length(utm_term) <= 100),
  ADD COLUMN IF NOT EXISTS referrer_host   text CHECK (char_length(referrer_host) <= 100),
  ADD COLUMN IF NOT EXISTS landing_page    text CHECK (char_length(landing_page) <= 200),
  ADD COLUMN IF NOT EXISTS first_visit_at  timestamptz,
  ADD COLUMN IF NOT EXISTS device_class    text CHECK (device_class IN ('phone', 'tablet', 'desktop')),
  ADD COLUMN IF NOT EXISTS assigned_at     timestamptz,
  ADD COLUMN IF NOT EXISTS confirmed_at    timestamptz,
  ADD COLUMN IF NOT EXISTS completed_at    timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_at    timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'puja_bookings_source_check') THEN
    ALTER TABLE public.puja_bookings
      ADD CONSTRAINT puja_bookings_source_check CHECK (source IN ('website', 'app'));
  END IF;
END $$;

ALTER TABLE public.puja_waitlist
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'website' CHECK (source IN ('website', 'app'));

CREATE INDEX IF NOT EXISTS puja_bookings_source_created_idx ON public.puja_bookings (source, created_at);

CREATE OR REPLACE FUNCTION public.puja_bookings_stamp_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'assigned'  THEN NEW.assigned_at  := coalesce(NEW.assigned_at, now()); END IF;
    IF NEW.status = 'confirmed' THEN NEW.confirmed_at := coalesce(NEW.confirmed_at, now()); END IF;
    IF NEW.status = 'completed' THEN NEW.completed_at := coalesce(NEW.completed_at, now()); END IF;
    IF NEW.status = 'cancelled' THEN NEW.cancelled_at := coalesce(NEW.cancelled_at, now()); END IF;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.puja_bookings_stamp_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS puja_bookings_stamp_status ON public.puja_bookings;
CREATE TRIGGER puja_bookings_stamp_status
  BEFORE UPDATE OF status ON public.puja_bookings
  FOR EACH ROW EXECUTE FUNCTION public.puja_bookings_stamp_status();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'puja_bookings' AND column_name = 'confirmed_at') THEN
    RAISE EXCEPTION 'puja_bookings.confirmed_at missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'puja_bookings_stamp_status' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'status trigger missing';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
             WHERE table_schema = 'public' AND table_name = 'puja_bookings'
               AND grantee IN ('anon', 'authenticated')) THEN
    RAISE EXCEPTION 'puja_bookings is granted to anon/authenticated';
  END IF;
END $$;

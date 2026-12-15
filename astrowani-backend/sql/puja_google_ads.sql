-- Google Ads click ids on puja bookings (owner, 2026-12-15: Performance Max campaigns
-- for puja booking). The website remembers the latest Google ad click for 90 days
-- (aw/analytics.js adClick) and sends it with the booking; the admin can then download
-- completed pujas, with the agreed price, as a Google Ads offline-conversion file
-- (GET /api/admin/puja-bookings/google-ads.csv). App bookings never carry these.
--
-- APPLIED 2026-12-15.

ALTER TABLE public.puja_bookings
  ADD COLUMN IF NOT EXISTS gclid       text CHECK (gclid  ~ '^[A-Za-z0-9_-]{10,250}$'),
  ADD COLUMN IF NOT EXISTS gbraid      text CHECK (gbraid ~ '^[A-Za-z0-9_-]{10,250}$'),
  ADD COLUMN IF NOT EXISTS wbraid      text CHECK (wbraid ~ '^[A-Za-z0-9_-]{10,250}$'),
  ADD COLUMN IF NOT EXISTS ad_click_at timestamptz;

CREATE INDEX IF NOT EXISTS puja_bookings_gclid_idx ON public.puja_bookings (completed_at) WHERE gclid IS NOT NULL;

DO $$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'puja_bookings'
        AND column_name IN ('gclid', 'gbraid', 'wbraid', 'ad_click_at')) <> 4 THEN
    RAISE EXCEPTION 'puja_bookings click id columns missing';
  END IF;
END $$;

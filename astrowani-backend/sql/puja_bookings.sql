-- Book a Pandit: doorstep puja booking requests (website first, app later).
--
-- APPLIED to production 2026-12-13 (owner's go-ahead). Verified after: RLS on,
-- zero anon/authenticated grants, and a real book / list / cancel through
-- src/pujaBookingRoutes.js against the live table (test row deleted).
--
-- MODEL (owner's decision 2026-12-11, after studying 99pandit.com): a row is a
-- REQUEST, not a sale. Nothing is paid online. Our team calls the customer,
-- assigns a pandit, agrees the final price, and the customer pays the pandit
-- after the puja. No price is shown or stored at request time (owner,
-- 2026-12-12: there are no packages); `final_price` is what was agreed.
--
-- Written only by the backend with the service-role client; customer_id comes
-- from the verified JWT, never the body. RLS on, no policies, no grants: anon
-- and authenticated keep ZERO privileges in public (CLAUDE.md CT/CU).
--
-- Idempotent: safe to re-run.

CREATE TABLE IF NOT EXISTS public.puja_bookings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference       text NOT NULL UNIQUE,                 -- shown to the customer, e.g. PJ-7K4M2Q
  customer_id     uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  customer_name   text NOT NULL,
  customer_phone  text,                                  -- copied at request time, for the team's call list

  puja_slug       text NOT NULL,                         -- aw/puja-content.js slug, or 'other'
  other_puja      text,
  samagri         boolean NOT NULL DEFAULT false,
  mode            text NOT NULL CHECK (mode IN ('home', 'online')),
  language        text,
  preferred_date  date,
  pandit_decides  boolean NOT NULL DEFAULT false,
  time_slot       text,
  notes           text,

  city_slug       text,
  city_name       text,
  state           text,
  country_slug    text NOT NULL DEFAULT 'india',
  address_line    text,
  locality        text,
  landmark        text,
  pincode         text,

  status          text NOT NULL DEFAULT 'requested'
                  CHECK (status IN ('requested', 'assigned', 'confirmed', 'completed', 'cancelled')),
  pandit_name     text,
  pandit_phone    text,
  final_price     integer,
  admin_notes     text,
  cancelled_by    text CHECK (cancelled_by IN ('customer', 'admin')),
  source          text NOT NULL DEFAULT 'website',
  team_reminded_at timestamptz,                          -- the "still waiting" email went out, or an admin saved it (src/pujaAlerts.js)

  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT puja_bookings_date_or_pandit CHECK (pandit_decides OR preferred_date IS NOT NULL),
  CONSTRAINT puja_bookings_other_named CHECK (puja_slug <> 'other' OR other_puja IS NOT NULL)
);

-- Added 2026-12-13 after the table was first applied (CREATE ... IF NOT EXISTS skips it there).
ALTER TABLE public.puja_bookings ADD COLUMN IF NOT EXISTS team_reminded_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_puja_bookings_customer ON public.puja_bookings (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_puja_bookings_status   ON public.puja_bookings (status, created_at DESC);

ALTER TABLE public.puja_bookings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.puja_bookings FROM anon, authenticated;

-- Self-check: fail loudly if the end state is not what this file promises.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'puja_bookings' AND rowsecurity) THEN
    RAISE EXCEPTION 'puja_bookings missing or RLS off';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
             WHERE table_schema = 'public' AND table_name = 'puja_bookings'
               AND grantee IN ('anon', 'authenticated')) THEN
    RAISE EXCEPTION 'puja_bookings is granted to anon/authenticated';
  END IF;
END $$;

-- Pandit registration: "Join as a Pandit" on the website (pandit-registration.html,
-- aw/pandit-join.js), reviewed in Admin -> Astrowani Puja Bookings -> Pandit Applications.
-- Backend: src/panditApplications.js.
--
-- One application per signed-in account (the mobile is verified by the website's OTP
-- sign-in, never typed). Sending again while it is still 'new' updates it.
--
-- jaati and gothra are personal and sensitive: service role only, never served to
-- customers, shown only in the admin. The photo is in a PRIVATE bucket and the admin
-- opens it through a short-lived signed URL.
--
-- APPLIED 2026-12-15.

CREATE TABLE IF NOT EXISTS public.pandit_applications (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id       uuid NOT NULL UNIQUE REFERENCES public.customers(id) ON DELETE CASCADE,
  full_name         text NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 80),
  phone             text,
  photo_path        text CHECK (photo_path ~ '^[0-9a-f-]{36}/[0-9a-z-]{8,40}\.jpg$'),
  gothra            text NOT NULL CHECK (char_length(gothra) BETWEEN 2 AND 40),
  jaati             text NOT NULL CHECK (char_length(jaati) BETWEEN 2 AND 60),
  languages         text[] NOT NULL DEFAULT '{}',
  experience_years  integer CHECK (experience_years BETWEEN 0 AND 80),
  cities            text[] NOT NULL DEFAULT '{}',
  other_cities      text CHECK (char_length(other_cities) <= 200),
  online_ok         boolean NOT NULL DEFAULT false,
  pujas             text[] NOT NULL DEFAULT '{}',
  other_pujas       text CHECK (char_length(other_pujas) <= 300),
  about             text CHECK (char_length(about) <= 600),
  status            text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'approved', 'rejected')),
  admin_notes       text CHECK (char_length(admin_notes) <= 1000),
  reviewed_at       timestamptz,
  source            text NOT NULL DEFAULT 'website' CHECK (source IN ('website', 'app')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pandit_applications_status_idx ON public.pandit_applications (status, created_at DESC);
CREATE INDEX IF NOT EXISTS pandit_applications_cities_idx ON public.pandit_applications USING gin (cities);
CREATE INDEX IF NOT EXISTS pandit_applications_pujas_idx ON public.pandit_applications USING gin (pujas);

ALTER TABLE public.pandit_applications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pandit_applications FROM anon, authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('pandit-photos', 'pandit-photos', false, 2097152, ARRAY['image/jpeg'])
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'pandit_applications' AND rowsecurity) THEN
    RAISE EXCEPTION 'pandit_applications missing or RLS off';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
             WHERE table_schema = 'public' AND table_name = 'pandit_applications'
               AND grantee IN ('anon', 'authenticated')) THEN
    RAISE EXCEPTION 'pandit_applications is granted to anon/authenticated';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'pandit-photos' AND NOT public) THEN
    RAISE EXCEPTION 'pandit-photos bucket missing or public';
  END IF;
END $$;

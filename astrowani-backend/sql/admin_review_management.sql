-- Admin review management.
--
-- WHY: the owner wants the admin to be able to (1) add as many reviews as it likes to
-- any astrologer, on top of real customer reviews, (2) hide/edit ANY astrologer review
-- (real or admin-added) but never delete one, and (3) manage a separate set of
-- "platform" reviews (about the Astrowani app itself, not any astrologer) where the
-- admin can also edit/replace the reviewer's name and photo. Run in Supabase SQL
-- editor. Safe to re-run.

-- ── Astrologer reviews: allow an admin-authored row with no real customer ──────
-- customer_id stays a FK/unique-with-astrologer_id for real customer reviews;
-- Postgres treats NULL as distinct in a UNIQUE constraint, so any number of
-- admin-added rows (customer_id NULL) can coexist for the same astrologer without
-- a separate partial index.
ALTER TABLE public.reviews ALTER COLUMN customer_id DROP NOT NULL;
ALTER TABLE public.reviews ADD COLUMN IF NOT EXISTS author_name text;
ALTER TABLE public.reviews ADD COLUMN IF NOT EXISTS is_admin_added boolean NOT NULL DEFAULT false;

-- ── Platform reviews: about the app itself, fully admin-authored ───────────────
CREATE TABLE IF NOT EXISTS public.platform_reviews (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_name  text NOT NULL DEFAULT 'Customer',
  customer_photo text,
  rating         int  NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment        text,
  is_hidden      boolean NOT NULL DEFAULT false,
  sort_order     int  NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_reviews_visible
  ON public.platform_reviews (is_hidden, sort_order, created_at DESC);

ALTER TABLE public.platform_reviews REPLICA IDENTITY FULL;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'platform_reviews'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.platform_reviews;
  END IF;
END
$$;

ALTER TABLE public.platform_reviews ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='platform_reviews' AND policyname='public read platform reviews') THEN
    CREATE POLICY "public read platform reviews" ON public.platform_reviews FOR SELECT USING (is_hidden = false);
  END IF;
END
$$;

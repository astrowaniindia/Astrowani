-- Book a Pandit referrals: share your code, get a gift when a new customer's puja is done.
--
-- Owner's decisions, 2026-12-13:
--   * the reward is a PHYSICAL gift the team sends (no wallet money, nothing automatic);
--   * it is earned only when the referred friend's puja is COMPLETED, so a booking made
--     with someone's code and never carried out earns nothing;
--   * only NEW customers count (account created at most 7 days before the booking).
--
-- The code is the customer's existing customers.referral_code (the app's "Refer a
-- friend" code). Kept SEPARATE from public.referrals on purpose: that table pays ₹25
-- into the wallet after a first consultation, and a puja referral must not trigger it.
--
-- One row per referred customer (their first puja booking), so a friend can earn the
-- sharer at most one gift. Status: pending (booked) -> earned (puja completed) ->
-- gift_sent; void if the team cancels the booking.
--
-- APPLIED to production 2026-12-13.

ALTER TABLE public.puja_bookings ADD COLUMN IF NOT EXISTS referral_code text;

CREATE TABLE IF NOT EXISTS public.puja_referrals (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_customer_id  uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  referred_customer_id  uuid NOT NULL UNIQUE REFERENCES public.customers(id) ON DELETE CASCADE,
  booking_id            uuid UNIQUE REFERENCES public.puja_bookings(id) ON DELETE SET NULL,
  code                  text NOT NULL,
  status                text NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'earned', 'gift_sent', 'void')),
  earned_at             timestamptz,
  gift_sent_at          timestamptz,
  gift_note             text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT puja_referrals_not_self CHECK (referrer_customer_id <> referred_customer_id)
);

CREATE INDEX IF NOT EXISTS idx_puja_referrals_referrer ON public.puja_referrals (referrer_customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_puja_referrals_status   ON public.puja_referrals (status, earned_at);

ALTER TABLE public.puja_referrals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.puja_referrals FROM anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'puja_referrals' AND rowsecurity) THEN
    RAISE EXCEPTION 'puja_referrals missing or RLS off';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
             WHERE table_schema = 'public' AND table_name = 'puja_referrals'
               AND grantee IN ('anon', 'authenticated')) THEN
    RAISE EXCEPTION 'puja_referrals is granted to anon/authenticated';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'puja_bookings' AND column_name = 'referral_code') THEN
    RAISE EXCEPTION 'puja_bookings.referral_code missing';
  END IF;
END $$;

-- Every referral code a new customer typed at signup, and what happened to it.
-- Before this, a rejected code left no trace on our side: a customer saying "my friend
-- used my code" could not be checked. Read by the admin's Referrals screen.
-- Service role only. APPLIED 2026-12-23. Safe to re-run.
CREATE TABLE IF NOT EXISTS public.referral_code_attempts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid REFERENCES public.customers(id) ON DELETE CASCADE,
  entered_text text NOT NULL,
  outcome      text NOT NULL,          -- applied | linked_by_admin | INVALID_CODE | OWN_CODE | TOO_LATE | ALREADY_REFERRED
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_referral_code_attempts_created ON public.referral_code_attempts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_referral_code_attempts_customer ON public.referral_code_attempts (customer_id);
ALTER TABLE public.referral_code_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.referral_code_attempts FROM anon, authenticated;
GRANT ALL ON public.referral_code_attempts TO service_role;

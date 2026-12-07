-- Admin-set "original" per-minute prices, shown struck through next to the real
-- price in the customer app (2026-12-07). Example: the astrologer charges Rs 10/min,
-- the admin enters 20, and customers see a struck-through Rs 20 beside Rs 10/min.
--
-- DISPLAY ONLY. Nothing that charges money reads these columns. Billing
-- (process_session_billing, chat_sessions.per_minute_charge), the wallet checks,
-- /api/call/initiate, /api/chat/initiate and astrologer earnings all keep using
-- chat_charge_per_minute / call_charge_per_minute / video_charge_per_minute.
--
-- One column per service, because each service already has its own real rate.
-- NULL means no strike. The backend serves a value only while it is HIGHER than
-- the live rate (src/originalPrice.js), checked at read time, so an astrologer
-- who later raises their own rate above it simply stops showing a strike.
--
-- Written only by PUT /api/admin/astrologers/:id/original-prices (service role).
-- No grants are added: anon and authenticated keep zero write privileges.

ALTER TABLE public.astrologers
  ADD COLUMN IF NOT EXISTS original_chat_price  numeric(10,2),
  ADD COLUMN IF NOT EXISTS original_call_price  numeric(10,2),
  ADD COLUMN IF NOT EXISTS original_video_price numeric(10,2);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'astrologers_original_chat_price_positive') THEN
    ALTER TABLE public.astrologers ADD CONSTRAINT astrologers_original_chat_price_positive
      CHECK (original_chat_price IS NULL OR original_chat_price > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'astrologers_original_call_price_positive') THEN
    ALTER TABLE public.astrologers ADD CONSTRAINT astrologers_original_call_price_positive
      CHECK (original_call_price IS NULL OR original_call_price > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'astrologers_original_video_price_positive') THEN
    ALTER TABLE public.astrologers ADD CONSTRAINT astrologers_original_video_price_positive
      CHECK (original_video_price IS NULL OR original_video_price > 0);
  END IF;
END $$;

COMMENT ON COLUMN public.astrologers.original_chat_price IS
  'Display only: admin-set "was" price struck through next to chat_charge_per_minute. Never billed.';
COMMENT ON COLUMN public.astrologers.original_call_price IS
  'Display only: admin-set "was" price struck through next to call_charge_per_minute. Never billed.';
COMMENT ON COLUMN public.astrologers.original_video_price IS
  'Display only: admin-set "was" price struck through next to video_charge_per_minute. Never billed.';

-- Self-verifying tail: raise if the end state is not what this file promises.
DO $$
DECLARE
  n int;
BEGIN
  SELECT count(*) INTO n FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'astrologers'
     AND column_name IN ('original_chat_price', 'original_call_price', 'original_video_price')
     AND data_type = 'numeric';
  IF n <> 3 THEN RAISE EXCEPTION 'original price columns: expected 3, found %', n; END IF;

  SELECT count(*) INTO n FROM pg_constraint
   WHERE conrelid = 'public.astrologers'::regclass AND contype = 'c'
     AND conname IN ('astrologers_original_chat_price_positive',
                     'astrologers_original_call_price_positive',
                     'astrologers_original_video_price_positive');
  IF n <> 3 THEN RAISE EXCEPTION 'original price CHECKs: expected 3, found %', n; END IF;

  -- anon / authenticated must not be able to write these (table- or column-level).
  SELECT count(*) INTO n FROM information_schema.role_table_grants
   WHERE table_schema = 'public' AND table_name = 'astrologers'
     AND grantee IN ('anon', 'authenticated')
     AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE');
  IF n <> 0 THEN RAISE EXCEPTION 'anon/authenticated hold % table write grants on astrologers', n; END IF;

  SELECT count(*) INTO n FROM information_schema.column_privileges
   WHERE table_schema = 'public' AND table_name = 'astrologers'
     AND column_name IN ('original_chat_price', 'original_call_price', 'original_video_price')
     AND grantee IN ('anon', 'authenticated')
     AND privilege_type IN ('INSERT', 'UPDATE');
  IF n <> 0 THEN RAISE EXCEPTION 'anon/authenticated hold % column write grants on original prices', n; END IF;
END $$;

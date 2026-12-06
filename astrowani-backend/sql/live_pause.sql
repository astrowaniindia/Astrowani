-- Live pause: an astrologer who is live can accept a chat / call / video consultation.
-- Accepting pauses the broadcast (viewers stay in the room and see a "back soon" overlay);
-- ending the consultation resumes it. See src/livePause.js.
--
-- Columns only. No grants: anon/authenticated hold no write privileges anywhere in public,
-- and reads of live_sessions are unchanged. Safe to re-run.

ALTER TABLE public.live_sessions ADD COLUMN IF NOT EXISTS is_paused    boolean NOT NULL DEFAULT false;
ALTER TABLE public.live_sessions ADD COLUMN IF NOT EXISTS paused_at    timestamptz;
ALTER TABLE public.live_sessions ADD COLUMN IF NOT EXISTS pause_reason text;

DO $$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'live_sessions'
        AND column_name IN ('is_paused', 'paused_at', 'pause_reason')) <> 3 THEN
    RAISE EXCEPTION 'live_pause: expected 3 new columns on live_sessions';
  END IF;
END
$$;

-- Voice notes: transcripts and contact-sharing flags (2026-11-30).
--
-- Additive only. Until the backend that uses these columns is deployed, nothing
-- reads or writes them. src/voiceNoteTranscripts.js fills them in.

alter table public.voice_notes
  add column if not exists transcript          text,
  add column if not exists transcript_model    text,
  add column if not exists transcribed_at      timestamptz,
  add column if not exists flagged             boolean not null default false,
  add column if not exists transcribe_attempts integer not null default 0,
  add column if not exists transcribe_error    text;

create index if not exists voice_notes_created_at_idx on public.voice_notes (created_at desc);
create index if not exists voice_notes_astrologer_idx on public.voice_notes (astrologer_id, created_at desc);

-- A flag can now come from a voice note as well as a chat or a call.
alter table public.session_flags drop constraint if exists session_flags_source_check;
alter table public.session_flags
  add constraint session_flags_source_check check (source = any (array['chat', 'call', 'voice_note']));

do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'voice_notes' and column_name = 'transcript') then
    raise exception 'voice_notes.transcript is missing';
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'session_flags_source_check'
                   and pg_get_constraintdef(oid) like '%voice_note%') then
    raise exception 'session_flags_source_check does not allow voice_note';
  end if;
end $$;

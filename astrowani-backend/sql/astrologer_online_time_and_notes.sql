-- Admin: how long each astrologer was online per day, and notes the team keeps per astrologer.
-- 2026-12-01.
--
-- ONLINE TIME. `astrologers.is_online` is written from many places (the vendor app's toggle,
-- sign-out, admin, account deletion...). Rather than chase every writer, a trigger on the
-- table records each transition: going online opens a row, going offline closes it. Nothing
-- existed before this, so history starts the moment this file is applied; astrologers who
-- are online at that moment get a row starting then (when they actually came on is unknown).
--
-- The trigger can NEVER block the astrologer update it hangs off: every failure is a WARNING.
-- It only fires when is_online actually changes, so the per-minute billing writes to
-- `astrologers` cost nothing.
--
-- "Online" is the astrologer's own toggle. A phone that died without going offline keeps
-- counting until something switches it off — the same caveat the dashboard card states.

create table if not exists public.astrologer_online_sessions (
  id            uuid primary key default gen_random_uuid(),
  astrologer_id uuid not null references public.astrologers(id) on delete cascade,
  started_at    timestamptz not null default now(),
  ended_at      timestamptz,
  check (ended_at is null or ended_at >= started_at)
);
create unique index if not exists astrologer_online_sessions_one_open
  on public.astrologer_online_sessions (astrologer_id) where ended_at is null;
create index if not exists astrologer_online_sessions_range
  on public.astrologer_online_sessions (started_at, ended_at);
alter table public.astrologer_online_sessions enable row level security;
revoke all on public.astrologer_online_sessions from anon, authenticated;

create or replace function public.track_astrologer_online()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    if new.is_online is true and (tg_op = 'INSERT' or old.is_online is distinct from true) then
      insert into astrologer_online_sessions (astrologer_id, started_at)
      values (new.id, now())
      on conflict (astrologer_id) where ended_at is null do nothing;
    elsif tg_op = 'UPDATE' and new.is_online is distinct from true and old.is_online is true then
      update astrologer_online_sessions set ended_at = now()
       where astrologer_id = new.id and ended_at is null;
    end if;
  exception when others then
    raise warning 'track_astrologer_online failed for %: %', new.id, sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.track_astrologer_online() from public, anon, authenticated;

drop trigger if exists astrologers_track_online_upd on public.astrologers;
create trigger astrologers_track_online_upd
  after update of is_online on public.astrologers
  for each row when (old.is_online is distinct from new.is_online)
  execute function public.track_astrologer_online();

drop trigger if exists astrologers_track_online_ins on public.astrologers;
create trigger astrologers_track_online_ins
  after insert on public.astrologers
  for each row when (new.is_online is true)
  execute function public.track_astrologer_online();

-- Seed whoever is online right now.
insert into public.astrologer_online_sessions (astrologer_id, started_at)
select id, now() from public.astrologers where is_online is true
on conflict (astrologer_id) where ended_at is null do nothing;

-- Seconds online inside [p_from, p_to) per astrologer. An open session counts up to now().
create or replace function public.astrologer_online_seconds(p_from timestamptz, p_to timestamptz)
returns table (astrologer_id uuid, seconds bigint, sessions bigint, first_on timestamptz, last_off timestamptz, open_now boolean)
language sql stable security definer set search_path = public as $$
  select s.astrologer_id,
         sum(greatest(0, extract(epoch from (least(coalesce(s.ended_at, now()), p_to) - greatest(s.started_at, p_from)))))::bigint,
         count(*)::bigint,
         min(greatest(s.started_at, p_from)),
         max(s.ended_at) filter (where s.ended_at is not null and s.ended_at < p_to),
         bool_or(s.ended_at is null)
    from astrologer_online_sessions s
   where s.started_at < p_to
     and coalesce(s.ended_at, now()) > p_from
   group by s.astrologer_id
$$;
revoke all on function public.astrologer_online_seconds(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.astrologer_online_seconds(timestamptz, timestamptz) to service_role;

-- NOTES. Free-text notes the team writes about an astrologer (what was discussed, promises,
-- follow-ups). Admin-only; nothing in either app reads this table.
create table if not exists public.astrologer_notes (
  id            uuid primary key default gen_random_uuid(),
  astrologer_id uuid not null references public.astrologers(id) on delete cascade,
  body          text not null check (char_length(btrim(body)) between 1 and 4000),
  author_email  text,
  pinned        boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists astrologer_notes_by_astrologer
  on public.astrologer_notes (astrologer_id, created_at desc);
alter table public.astrologer_notes enable row level security;
revoke all on public.astrologer_notes from anon, authenticated;

-- Self-check: fail loudly if the end state is not what this file promises.
do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'astrologers_track_online_upd') then
    raise exception 'online trigger missing';
  end if;
  if has_table_privilege('anon', 'public.astrologer_notes', 'select')
     or has_table_privilege('authenticated', 'public.astrologer_notes', 'select')
     or has_table_privilege('anon', 'public.astrologer_online_sessions', 'select') then
    raise exception 'notes/online tables are readable by a client role';
  end if;
end $$;

-- ── Added 2026-12-01 (APPLIED): `estimated` marks sessions rebuilt from PostHog's
-- availability_toggled events (scripts/importOnlineHistoryFromPostHog.js) rather than
-- recorded by the trigger. The RPC reports it so the admin can label those days.
alter table public.astrologer_online_sessions add column if not exists estimated boolean not null default false;
drop function if exists public.astrologer_online_seconds(timestamptz, timestamptz);
create function public.astrologer_online_seconds(p_from timestamptz, p_to timestamptz)
returns table (astrologer_id uuid, seconds bigint, sessions bigint, first_on timestamptz, last_off timestamptz, open_now boolean, estimated boolean)
language sql stable security definer set search_path = public as $$
  select s.astrologer_id,
         sum(greatest(0, extract(epoch from (least(coalesce(s.ended_at, now()), p_to) - greatest(s.started_at, p_from)))))::bigint,
         count(*)::bigint,
         min(greatest(s.started_at, p_from)),
         max(s.ended_at) filter (where s.ended_at is not null and s.ended_at < p_to),
         bool_or(s.ended_at is null),
         bool_or(s.estimated)
    from astrologer_online_sessions s
   where s.started_at < p_to
     and coalesce(s.ended_at, now()) > p_from
   group by s.astrologer_id
$$;
revoke all on function public.astrologer_online_seconds(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.astrologer_online_seconds(timestamptz, timestamptz) to service_role;

-- Live features, 2026-12-07: paid public questions and scheduled lives.
--
-- live_questions   a customer pays (default Rs 21, app_settings.live_question_price) to
--                  pin a question on a live. 50/50 between the astrologer and the
--                  platform, the same split as gifts. The money moves in
--                  transfer_customer_to_vendor + adjust_admin_wallet; this table is the
--                  record of what was asked and whether it was answered.
-- live_schedules   an astrologer announces a live in advance; followers (favorites) are
--                  told when it is scheduled and reminded shortly before it starts.
--
-- Both are service-role only, like every other table written by the backend.

create table if not exists public.live_questions (
  id uuid primary key default gen_random_uuid(),
  live_session_id uuid not null references public.live_sessions(id) on delete cascade,
  astrologer_id uuid references public.astrologers(id) on delete set null,
  customer_id uuid references public.customers(id) on delete set null,
  customer_name text,
  question text not null,
  amount numeric(10,2) not null,
  vendor_credit numeric(10,2) not null,
  platform_cut numeric(10,2) not null,
  status text not null default 'open' check (status in ('open', 'answered')),
  idempotency_key text not null unique,
  created_at timestamptz not null default now(),
  answered_at timestamptz
);
create index if not exists live_questions_session_idx on public.live_questions (live_session_id, created_at);

create table if not exists public.live_schedules (
  id uuid primary key default gen_random_uuid(),
  astrologer_id uuid not null references public.astrologers(id) on delete cascade,
  title text,
  starts_at timestamptz not null,
  status text not null default 'scheduled'
    check (status in ('scheduled', 'cancelled', 'started', 'expired')),
  announced_at timestamptz,
  reminded_at timestamptz,
  live_session_id uuid references public.live_sessions(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists live_schedules_upcoming_idx on public.live_schedules (status, starts_at);
create index if not exists live_schedules_astrologer_idx on public.live_schedules (astrologer_id, starts_at);

alter table public.live_questions enable row level security;
alter table public.live_schedules enable row level security;
revoke all on public.live_questions from anon, authenticated;
revoke all on public.live_schedules from anon, authenticated;

do $$
begin
  if exists (
    select 1 from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name in ('live_questions', 'live_schedules')
      and grantee in ('anon', 'authenticated')
  ) then
    raise exception 'live_extras: anon/authenticated still hold grants';
  end if;
end $$;

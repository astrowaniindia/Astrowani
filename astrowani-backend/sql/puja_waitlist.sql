-- Book a Pandit: "Notify me" for places we have not opened in yet (2026-12-13).
--
-- Only Jaipur takes bookings. Every other city and every country has a coming-soon
-- page with a "Notify me when it opens" button; a tap saves one row here. The team
-- reads the counts in admin (Puja Bookings -> Waitlist) to decide which city opens
-- next, and tells these customers when it does.
--
-- APPLIED to production 2026-12-13.
--
-- One row per customer per place (the button is idempotent). Service role only,
-- like every other table: RLS on, no anon/authenticated grants.

create table if not exists public.puja_waitlist (
  id           uuid primary key default gen_random_uuid(),
  customer_id  uuid not null references public.customers(id) on delete cascade,
  place_kind   text not null check (place_kind in ('city', 'country')),
  place_slug   text not null check (place_slug ~ '^[a-z-]{2,40}$'),
  place_name   text check (place_name is null or length(place_name) <= 80),
  puja_slug    text check (puja_slug is null or puja_slug ~ '^[a-z-]{2,60}$'),
  created_at   timestamptz not null default now(),
  notified_at  timestamptz,
  unique (customer_id, place_kind, place_slug)
);

create index if not exists puja_waitlist_place_idx on public.puja_waitlist (place_kind, place_slug);

alter table public.puja_waitlist enable row level security;
revoke all on public.puja_waitlist from anon, authenticated;

do $$
begin
  if not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'puja_waitlist') then
    raise exception 'puja_waitlist was not created';
  end if;
  if exists (select 1 from information_schema.role_table_grants
             where table_schema = 'public' and table_name = 'puja_waitlist' and grantee in ('anon', 'authenticated')) then
    raise exception 'puja_waitlist must have no anon/authenticated grants';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.puja_waitlist'::regclass) then
    raise exception 'puja_waitlist must have RLS on';
  end if;
end $$;

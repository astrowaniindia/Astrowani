-- Book a Pandit: ratings and proof of the puja (owner, 2026-12-13).
--
-- puja_reviews  A customer rates their OWN booking once it is completed (1 to 5 stars and
--               an optional comment). Only real reviews from completed bookings exist, so the
--               puja pages can show them as they are. The team can hide one (abuse, a phone
--               number, a complaint that belongs with support); hidden reviews are never served.
--
-- puja_proof    Photos and short videos of the puja, uploaded by the team from the admin. The
--               files live in the PRIVATE `puja-proof` storage bucket (a customer's home is in
--               them), are uploaded straight from the admin browser through a signed upload URL,
--               and are shown to the customer through short-lived signed URLs. Nothing is shown
--               until the team presses "Share with customer" (puja_bookings.proof_shared_at),
--               which also sends the customer a notification.
--
-- APPLIED to production 2026-12-13 (tables, column and bucket).
--
-- Service role only, like every other table: RLS on, no anon/authenticated grants.

create table if not exists public.puja_reviews (
  id             uuid primary key default gen_random_uuid(),
  booking_id     uuid not null unique references public.puja_bookings(id) on delete cascade,
  customer_id    uuid not null references public.customers(id) on delete cascade,
  puja_slug      text not null,
  city_name      text,
  reviewer_name  text check (reviewer_name is null or length(reviewer_name) <= 40),
  rating         smallint not null check (rating between 1 and 5),
  comment        text check (comment is null or length(comment) <= 600),
  hidden         boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists puja_reviews_puja_idx on public.puja_reviews (puja_slug, created_at desc) where not hidden;

create table if not exists public.puja_proof (
  id          uuid primary key default gen_random_uuid(),
  booking_id  uuid not null references public.puja_bookings(id) on delete cascade,
  kind        text not null check (kind in ('photo', 'video')),
  path        text not null unique check (path ~ '^[0-9a-f-]{36}/[0-9a-z-]{8,80}\.(jpg|jpeg|png|webp|mp4|mov)$'),
  bytes       bigint,
  created_at  timestamptz not null default now()
);
create index if not exists puja_proof_booking_idx on public.puja_proof (booking_id, created_at);

alter table public.puja_bookings add column if not exists proof_shared_at timestamptz;

alter table public.puja_reviews enable row level security;
alter table public.puja_proof enable row level security;
revoke all on public.puja_reviews from anon, authenticated;
revoke all on public.puja_proof from anon, authenticated;

-- The private bucket. 100 MB per file, photos and videos only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('puja-proof', 'puja-proof', false, 104857600,
        array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

do $$
begin
  if exists (select 1 from information_schema.role_table_grants
             where table_schema = 'public' and table_name in ('puja_reviews', 'puja_proof')
               and grantee in ('anon', 'authenticated')) then
    raise exception 'puja_reviews / puja_proof must have no anon/authenticated grants';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.puja_reviews'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.puja_proof'::regclass) then
    raise exception 'puja_reviews / puja_proof must have RLS on';
  end if;
  if (select public from storage.buckets where id = 'puja-proof') is distinct from false then
    raise exception 'the puja-proof bucket must exist and be private';
  end if;
end $$;

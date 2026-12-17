-- 2026-12-17: "Where do you live now?" on the Join as a Pandit form. Free text, so a
-- pandit can write any city, town or village; it is stored as typed (spaces tidied).
-- Nullable because applications sent before this date do not have it; the form and
-- the server require it on every new or updated application.
-- APPLIED 2026-12-17.
alter table public.pandit_applications add column if not exists current_city text;
alter table public.pandit_applications drop constraint if exists pandit_applications_current_city_check;
alter table public.pandit_applications add constraint pandit_applications_current_city_check
  check (current_city is null or char_length(current_city) between 2 and 120);

do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'pandit_applications' and column_name = 'current_city') then
    raise exception 'pandit_applications.current_city missing';
  end if;
  if exists (select 1 from information_schema.role_table_grants
             where table_schema = 'public' and table_name = 'pandit_applications'
               and grantee in ('anon', 'authenticated')) then
    raise exception 'pandit_applications is granted to anon/authenticated';
  end if;
end $$;

-- 2026-12-15: the Join as a Pandit form now lets a pandit search and add any number of
-- places (joined by "; "), so other_cities can hold more than the old 200 characters.
-- Loosens a limit only; nothing else changes.
alter table public.pandit_applications drop constraint if exists pandit_applications_other_cities_check;
alter table public.pandit_applications add constraint pandit_applications_other_cities_check
  check (char_length(other_cities) <= 1000);

-- Daily "Today's katha is ready" notification.
--
-- NOT APPLIED YET. Apply it only after the videos are live: a tap opens the
-- app, which needs /api/videos, and app builds
-- without the 'VideoPlayer' deep link open the notification list instead.
--
-- It is created switched OFF (enabled defaults to false). Turn it on in
-- admin -> Notification Center -> Automations. The time and wording can be
-- edited there too; the database row is the authority once it exists.

insert into public.notification_automations
  (key, name, description, trigger_type, schedule_time, schedule_days, event_name, delay_minutes,
   audience, filters, category, title, body, title_hi, body_hi, deep_link, cooldown_days, max_per_run)
values
  ('daily_katha', 'Daily katha',
   'Every evening: today''s katha is ready. A tap plays it directly.',
   'schedule', '19:00', null, null, 0,
   'all_customers', '{"hasDevice":true}'::jsonb, 'engagement',
   'Today''s katha is ready 🪔', 'Watch it now and share it with your family.',
   'आज की कथा तैयार है 🪔', 'अभी देखें और परिवार के साथ शेयर करें।',
   'VideoPlayer', 0, 5000)
on conflict (key) do nothing;

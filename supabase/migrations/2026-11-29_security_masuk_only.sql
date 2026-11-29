-- Run this once in the Supabase SQL editor.
-- security_guards.masuk_only: guards who only do Absen Masuk — no Absen
-- Pulang, no patrols, and no shift on the schedule to check against (so
-- the app doesn't ask them to Ganti Shift). Rahmat is the first.

alter table security_guards
  add column if not exists masuk_only boolean not null default false;

update security_guards
set masuk_only = true, needs_patrol = false
where lower(trim(name)) = 'rahmat';

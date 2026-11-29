-- IPL / Iuran app schema
-- Run this in the Supabase SQL editor (Project > SQL Editor > New query)

create extension if not exists "pgcrypto";

-- One row: the current monthly fee. Kept as a table (not hardcoded) so the
-- treasurer can update it from the Settings page without touching code.
create table if not exists settings (
  id int primary key default 1,
  monthly_amount numeric(12,2) not null default 50000,
  -- Kas balance carried over from before this app tracked payments/
  -- expenses individually — added to the running totals on /report so
  -- "Kas Saat Ini" reflects the real treasury, not just what's been
  -- recorded here. Split by kas_type like everything else (see
  -- payments.kas_type below).
  opening_balance_bri numeric(12,2) not null default 0,
  opening_balance_tunai numeric(12,2) not null default 0,
  updated_at timestamptz not null default now(),
  constraint settings_singleton check (id = 1)
);
insert into settings (id, monthly_amount) values (1, 50000)
  on conflict (id) do nothing;

alter table settings add column if not exists opening_balance_bri numeric(12,2) not null default 0;
alter table settings add column if not exists opening_balance_tunai numeric(12,2) not null default 0;

-- Which WhatsApp gateway sendWhatsAppMessage (src/lib/whatsapp.ts) uses —
-- toggleable from Pengaturan without a redeploy, since unofficial gateways
-- like Fonnte/Wablas can silently stop delivering and switching provider
-- is the quickest mitigation.
alter table settings add column if not exists whatsapp_provider text not null default 'fonnte';
alter table settings drop constraint if exists settings_whatsapp_provider_check;
alter table settings add constraint settings_whatsapp_provider_check
  check (whatsapp_provider in ('fonnte', 'wablas', 'manual', 'off'));

-- On/off switch for Asisten Kiwari, the WhatsApp auto-reply for warga who
-- chat the Wablas number (src/lib/waBot.ts). Off by default; no UI while
-- the bot is private, so flip it here with an update. Bot replies are
-- logged in wa_messages with sent_by = 'bot'.
alter table settings add column if not exists whatsapp_bot_enabled boolean not null default false;

create table if not exists households (
  id uuid primary key default gen_random_uuid(),
  unit_no text not null,           -- e.g. "Blok A No. 12"
  name text not null,              -- head of household
  phone text,
  phone_pasangan text,             -- spouse/emergency contact number
  -- Cnvm use 24
  omma-separated other names who might send the transfer (e.g. spouse)
  -- — a unit can have one registered head of household but several people
  -- actually paying, and the bank receipt shows whoever sent it. Used by
  -- the "Bayar IPL" receipt OCR matcher on /login as extra name candidates.
  alt_names text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table households add column if not exists phone_pasangan text;

alter table households add column if not exists alt_names text;

-- When "Kirim Info Login" (households/actions.ts sendLoginInvite) last
-- successfully sent this household's login credentials over WhatsApp —
-- null if never sent. Shown as a "Sent" status on /households.
alter table households add column if not exists login_invite_sent_at timestamptz;

-- status: "confirmed" (recorded by pengurus, or approved) vs "pending"
-- (self-submitted via the public "Bayar IPL" form on /login, not yet
-- verified). Only "confirmed" rows count toward Lunas/totals anywhere in
-- the app. The unique constraint applies regardless of status, so a
-- pending claim blocks a duplicate submission for the same period until a
-- pengurus confirms or rejects (deletes) it.
create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id) on delete cascade,
  period_year int not null,
  period_month int not null check (period_month between 1 and 12),
  amount numeric(12,2) not null,
  paid_date date not null default current_date,
  note text,
  recorded_by text,                -- email of the admin who entered it
  status text not null default 'confirmed' check (status in ('pending', 'confirmed')),
  receipt_path text,                -- Storage object path for uploaded bukti transfer, if any
  -- Which physical kas the money landed in: 'tunai' (petty cash, held by
  -- pengurus) or 'bri' (the household's bank BRI account). Defaults to
  -- 'bri' since most residents pay by transfer; a minority still pay cash
  -- in person. Self-submitted "Bayar IPL" claims (paymentClaim.ts) always
  -- set this to 'bri' explicitly since they require a transfer receipt.
  kas_type text not null default 'bri' check (kas_type in ('tunai', 'bri')),
  created_at timestamptz not null default now(),
  unique (household_id, period_year, period_month)
);

alter table payments add column if not exists status text
  not null default 'confirmed' check (status in ('pending', 'confirmed'));
alter table payments add column if not exists receipt_path text;
alter table payments add column if not exists kas_type text
  not null default 'bri' check (kas_type in ('tunai', 'bri'));

-- Temporary correction switch for Kelola Pembayaran: lets a pengurus pull
-- one confirmed payment out of every Lunas/total calculation (dashboard,
-- report, CSV export) without touching the row itself — e.g. while
-- reconciling a discrepancy against an older manual (pre-app) report. The
-- record and its status stay exactly as recorded; this only gates whether
-- it's counted, and is meant to be flipped back once resolved.
alter table payments add column if not exists excluded boolean not null default false;

-- Private bucket for uploaded payment receipts ("bukti transfer"). No public
-- read policy — only the service_role key (server-side) can read/write, so
-- receipts are never directly browsable; pengurus view them via signed URLs
-- generated on demand from the Verifikasi Pembayaran queue.
insert into storage.buckets (id, name, public)
values ('bukti-transfer', 'bukti-transfer', false)
on conflict (id) do nothing;

-- Same treatment as bukti-transfer above, but for Pengeluaran receipts —
-- private, service_role-only, viewed via signed URLs on demand from
-- /expenses.
insert into storage.buckets (id, name, public)
values ('bukti-pengeluaran', 'bukti-pengeluaran', false)
on conflict (id) do nothing;

create table if not exists activity_log (
  id uuid primary key default gen_random_uuid(),
  actor_email text,
  action text not null,            -- e.g. "payment.create", "household.create"
  detail text,
  created_at timestamptz not null default now()
);

create index if not exists payments_period_idx on payments (period_year, period_month);
create index if not exists payments_household_idx on payments (household_id);

-- Roles: "warga" (resident, read-only) vs "pengurus" (admin, full access).
-- One row per auth user. New signups default to "warga" (least privilege);
-- promote someone to "pengurus" by updating their row here. household_id
-- ties a warga login to their own household so the app can show their
-- personal payment status; pengurus accounts leave it null.
create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'warga' check (role in ('warga', 'pengurus')),
  household_id uuid references households(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table profiles add column if not exists household_id uuid
  references households(id) on delete set null;

-- Auto-create a profile row whenever a new auth user is created (e.g. via
-- Authentication > Users > Add user), defaulting to the "warga" role.
create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, role) values (new.id, 'warga')
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- Backfill: any auth user that already existed before roles were introduced
-- is grandfathered in as "pengurus" so nobody loses access on this migration.
insert into profiles (id, role)
select id, 'pengurus' from auth.users
on conflict (id) do nothing;

-- security definer: these run as the function owner, which bypasses RLS on
-- profiles for this one internal lookup. Without this, evaluating them can
-- recurse into the "pengurus read all profiles" policy below (which itself
-- calls is_pengurus()) and blow the stack — Postgres doesn't guarantee OR
-- short-circuit order across combined RLS policies, so this isn't optional.
create or replace function is_pengurus()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from profiles where id = auth.uid() and role = 'pengurus'
  );
$$;

create or replace function my_household_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select household_id from profiles where id = auth.uid();
$$;

-- Row Level Security: pengurus can read/write everything. Warga can only
-- read their own household's data (via profiles.household_id) — never
-- other residents' payments, contact info, or the activity log. There is
-- no public sign-up flow in the app, so create admin accounts manually in
-- Supabase Auth (see README).
alter table settings enable row level security;
alter table households enable row level security;
alter table payments enable row level security;
alter table activity_log enable row level security;
alter table profiles enable row level security;

drop policy if exists "authenticated write settings" on settings;
drop policy if exists "authenticated read settings" on settings;
drop policy if exists "pengurus write settings" on settings;
create policy "authenticated read settings" on settings
  for select to authenticated using (true);
create policy "pengurus write settings" on settings
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

drop policy if exists "authenticated all households" on households;
drop policy if exists "authenticated read households" on households;
drop policy if exists "pengurus write households" on households;
create policy "authenticated read households" on households
  for select to authenticated using (
    is_pengurus() or id = my_household_id()
  );
create policy "pengurus write households" on households
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

drop policy if exists "authenticated all payments" on payments;
drop policy if exists "authenticated read payments" on payments;
drop policy if exists "pengurus write payments" on payments;
create policy "authenticated read payments" on payments
  for select to authenticated using (
    is_pengurus() or household_id = my_household_id()
  );
create policy "pengurus write payments" on payments
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

-- activity_log is an internal admin audit trail (shown on the Pengaturan
-- page, which is pengurus-only) — not exposed to warga at all.
drop policy if exists "authenticated all activity_log" on activity_log;
drop policy if exists "pengurus all activity_log" on activity_log;
create policy "pengurus all activity_log" on activity_log
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

drop policy if exists "read own profile" on profiles;
create policy "read own profile" on profiles
  for select to authenticated using (id = auth.uid());
drop policy if exists "pengurus read all profiles" on profiles;
create policy "pengurus read all profiles" on profiles
  for select to authenticated using (is_pengurus());
drop policy if exists "pengurus update profiles" on profiles;
create policy "pengurus update profiles" on profiles
  for update to authenticated using (is_pengurus()) with check (is_pengurus());

-- Public-safe cuts of households/payments for the Laporan page: warga can
-- see every unit's payment status there (community-wide transparency,
-- unlike Dashboard which stays scoped to their own household), but never
-- names, phone numbers, notes, or who recorded a payment. Views run as
-- their owner by default, which bypasses the base tables' RLS — that's
-- intentional since the view itself already strips the sensitive columns;
-- GRANT still limits it to logged-in users only.
create or replace view households_public as
select id, unit_no, is_active from households;
grant select on households_public to authenticated;

create or replace view payments_public as
select household_id, period_year, period_month, amount, kas_type
from payments
where status = 'confirmed' and not excluded;
grant select on payments_public to authenticated;

-- Other income collected from residents beyond the recurring monthly IPL —
-- one-off contributions tied to a specific event (e.g. "Sumbangan Agustus
-- 2026", "Sumbangan HUT RI"). event_name is free text since these aren't a
-- fixed set of categories and the amount isn't a fixed nominal like
-- monthly_amount. No unique constraint (unlike payments) — a household can
-- contribute to the same event more than once. Same privacy treatment as
-- payments: pengurus see everything, warga only their own household's rows
-- — plus, unlike payments, a contribution can come from outside any
-- household (e.g. "Sumbangan Developer", RW/RT), in which case household_id
-- is null and source_name carries the free-text label instead. Those rows
-- are visible to everyone (no household to keep private). The app enforces
-- "at least one of household_id / source_name is set" — not a DB
-- constraint, to keep this alterable without a guarded migration.
create table if not exists contributions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid references households(id) on delete cascade,
  source_name text,                -- used instead of household_id for a non-resident source
  event_name text not null,
  amount numeric(12,2) not null,
  contribution_date date not null default current_date,
  note text,
  recorded_by text,                -- email of the pengurus who entered it
  kas_type text not null default 'bri' check (kas_type in ('tunai', 'bri')),
  created_at timestamptz not null default now()
);

create index if not exists contributions_household_idx on contributions (household_id);
create index if not exists contributions_date_idx on contributions (contribution_date);

alter table contributions alter column household_id drop not null;
alter table contributions add column if not exists source_name text;

-- Same temporary correction switch as payments.excluded (see comment
-- there) — lets a pengurus pull a contribution out of Total
-- Terkumpul/Kas Saat Ini without deleting it, e.g. while reconciling
-- against an older manual report.
alter table contributions add column if not exists excluded boolean not null default false;

alter table contributions enable row level security;

drop policy if exists "authenticated read contributions" on contributions;
create policy "authenticated read contributions" on contributions
  for select to authenticated using (
    is_pengurus() or household_id = my_household_id() or household_id is null
  );

drop policy if exists "pengurus write contributions" on contributions;
create policy "pengurus write contributions" on contributions
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

-- Public-safe cut for the Sumbangan page (Warga x Acara grid + Lain-lain
-- list) and Laporan's Kas Saat Ini/yearly totals — same treatment as
-- payments_public above: strips notes and who-recorded-it, but keeps
-- event_name/source_name since neither is sensitive (they're what makes
-- the community-wide grid and Lain-lain list meaningful for warga too).
--
-- Dropped and recreated rather than "create or replace" — Postgres won't
-- let create-or-replace reorder/insert columns ahead of existing ones
-- (source_name/event_name land before amount here), only append at the
-- end, so replace alone errors on an already-existing older version of
-- this view.
drop view if exists contributions_public;
create view contributions_public as
select household_id, source_name, event_name, amount, kas_type, contribution_date
from contributions
where not excluded;
grant select on contributions_public to authenticated;

-- Community expenses (Pengeluaran) — e.g. keamanan, kebersihan, perbaikan.
-- Not tied to a household, so no privacy concern reading it: pengurus sees
-- the full history immediately, but warga only sees an entry once it's
-- released (status = 'released') — see status column below.
create table if not exists expenses (
  id uuid primary key default gen_random_uuid(),
  expense_date date not null default current_date,
  description text not null,
  amount numeric(12,2) not null,
  recorded_by text,                -- email of the pengurus who entered it
  -- Which kas the expense was paid out of — see payments.kas_type.
  kas_type text not null default 'bri' check (kas_type in ('tunai', 'bri')),
  created_at timestamptz not null default now()
);

create index if not exists expenses_date_idx on expenses (expense_date);

alter table expenses add column if not exists kas_type text
  not null default 'bri' check (kas_type in ('tunai', 'bri'));

-- New entries start as 'draft': visible and counted in pengurus's own
-- Laporan right away, but hidden from warga until a pengurus releases it
-- (see "authenticated read expenses" policy below).
alter table expenses add column if not exists status text
  not null default 'draft' check (status in ('draft', 'released'));

-- Storage object path for an uploaded bukti pengeluaran (receipt/proof of
-- spend), if any — same treatment as payments.receipt_path.
alter table expenses add column if not exists receipt_path text;

alter table expenses enable row level security;

drop policy if exists "authenticated read expenses" on expenses;
create policy "authenticated read expenses" on expenses
  for select to authenticated using (status = 'released' or is_pengurus());

drop policy if exists "pengurus write expenses" on expenses;
create policy "pengurus write expenses" on expenses
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

-- Internal moves of money between the two kas — e.g. the treasurer
-- withdraws cash from the bank BRI account to top up petty cash on hand
-- (direction 'bri_to_tunai'), or deposits leftover cash back into the
-- bank (direction 'tunai_to_bri'). Not income or an expense — the total
-- treasury balance is unchanged, only the split between the two kas
-- moves. Read is open to any authenticated user (same transparency as
-- expenses); only pengurus can record one.
create table if not exists cash_transfers (
  id uuid primary key default gen_random_uuid(),
  transfer_date date not null default current_date,
  amount numeric(12,2) not null,
  direction text not null check (direction in ('bri_to_tunai', 'tunai_to_bri')),
  note text,
  recorded_by text,                -- email of the pengurus who entered it
  created_at timestamptz not null default now()
);

create index if not exists cash_transfers_date_idx on cash_transfers (transfer_date);

-- Storage object path for an uploaded bukti transfer kas (e.g. the ATM
-- slip for a Tarik Tunai), if any — same treatment as expenses.receipt_path.
alter table cash_transfers add column if not exists receipt_path text;

-- Same treatment as bukti-pengeluaran, but for Transfer Kas receipts —
-- private, service_role-only, viewed via signed URLs on /mutasi.
insert into storage.buckets (id, name, public)
values ('bukti-transfer-kas', 'bukti-transfer-kas', false)
on conflict (id) do nothing;

alter table cash_transfers enable row level security;

drop policy if exists "authenticated read cash_transfers" on cash_transfers;
create policy "authenticated read cash_transfers" on cash_transfers
  for select to authenticated using (true);

drop policy if exists "pengurus write cash_transfers" on cash_transfers;
create policy "pengurus write cash_transfers" on cash_transfers
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

-- Loans (hutang/piutang) the kas has extended to personnel, and
-- their repayments — a running per-person receivable ("Piutang"). Giving a
-- loan is normally real cash leaving Kas BRI/Tunai (same treatment as an
-- expense, via kas_type), and a repayment is cash coming back in — so
-- both normally feed into the Kas Tunai/Kas BRI totals on /report exactly
-- like expenses do. affects_kas is the escape hatch for a loan that
-- predates this app's tracking (the cash already left the kas before any
-- opening balance/expense was recorded here) — set it false so the
-- outstanding amount still counts in the Piutang total without being
-- double-subtracted from Kas Saat Ini. The Piutang page always inserts
-- affects_kas = true; false is only ever set via a one-off backfill script.
-- The outstanding total itself ("Piutang Personel") is shown as separate
-- info on /report, deliberately never summed into "Kas Saat Ini" — it
-- isn't liquid cash, it's money owed back. Row-level detail (who borrowed
-- what, via personnel_loans directly) stays pengurus-only end to end
-- (/piutang redirects warga away) — both read and write are gated by
-- is_pengurus() below. The kas-balance *effect* of loans (amount,
-- kas_type, transaction_type, affects_kas — no person_name) is still
-- exposed to warga via personnel_loans_public further down, so Kas Saat
-- Ini's Petty Cash/Kas BRI split matches exactly what pengurus see.
create table if not exists personnel_loans (
  id uuid primary key default gen_random_uuid(),
  person_name text not null,
  amount numeric(12,2) not null,
  transaction_type text not null check (transaction_type in ('pinjam', 'bayar')),
  transaction_date date not null default current_date,
  kas_type text not null default 'bri' check (kas_type in ('tunai', 'bri')),
  affects_kas boolean not null default true,
  note text,
  recorded_by text,                -- email of the pengurus who entered it
  created_at timestamptz not null default now()
);

create index if not exists personnel_loans_person_idx on personnel_loans (person_name);
create index if not exists personnel_loans_date_idx on personnel_loans (transaction_date);

alter table personnel_loans add column if not exists affects_kas boolean not null default true;

alter table personnel_loans enable row level security;

-- Pengurus-only end to end, unlike expenses/contributions — a warga-facing
-- read policy was dropped in favor of this single "for all" policy, so
-- reads are gated the same as writes.
drop policy if exists "authenticated read personnel_loans" on personnel_loans;
drop policy if exists "pengurus write personnel_loans" on personnel_loans;
create policy "pengurus read write personnel_loans" on personnel_loans
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

-- Public-safe cut so warga's Kas Saat Ini reflects the same kas-balance
-- effect of personnel loans that pengurus see — strips person_name/note/
-- recorded_by/transaction_date, keeping only what's needed to apply the
-- same per-loan kas adjustment (amount, kas_type, transaction_type,
-- affects_kas). Same treatment as payments_public/contributions_public:
-- the view runs as its owner, bypassing personnel_loans' pengurus-only
-- RLS, which is intentional since the view itself already strips every
-- identifying column — who borrowed what stays pengurus-only via the
-- base table.
--
-- Dropped and recreated rather than "create or replace" — an earlier,
-- since-reverted version of this view only had (amount, transaction_type),
-- and Postgres won't let create-or-replace insert a column (kas_type)
-- ahead of an existing one, only append at the end.
drop view if exists personnel_loans_public;
create view personnel_loans_public as
select amount, kas_type, transaction_type, affects_kas from personnel_loans;
grant select on personnel_loans_public to authenticated;

-- Security guard roster and their shift schedule (Jadwal Security) — first
-- piece of a larger system that will later add attendance (Absen
-- Kehadiran, photo check-in) and daily patrol reports (Laporan Patroli),
-- which pengurus will use together with this schedule to decide
-- bonus/insentif per guard. Deliberately minimal for now: just who's
-- rostered and what shift they're assigned each day.
create table if not exists security_guards (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- One row per guard per day — explicit rather than computed from a
-- repeating pattern, even though the current roster does follow a fixed
-- 5-day rotation (OFF/Pagi/OFF/Malam/Malam, staggered per guard). Shifts
-- get manually revised in practice (the source spreadsheet this was
-- seeded from is itself a "Revisi"), so storing each day explicitly means
-- a one-off swap or leave doesn't require modeling pattern exceptions —
-- same reasoning as payments/expenses being explicit rows rather than a
-- computed recurring schedule.
create table if not exists security_shifts (
  id uuid primary key default gen_random_uuid(),
  guard_id uuid not null references security_guards(id) on delete cascade,
  shift_date date not null,
  shift_type text not null check (shift_type in ('pagi', 'malam', 'off')),
  note text,
  recorded_by text,                -- email of the pengurus who entered it
  created_at timestamptz not null default now(),
  unique (guard_id, shift_date)
);

create index if not exists security_shifts_date_idx on security_shifts (shift_date);

alter table security_guards enable row level security;
alter table security_shifts enable row level security;

-- Pengurus-only end to end, same treatment as personnel_loans — not
-- warga-facing (yet; the attendance/patrol phases may change that).
drop policy if exists "pengurus read write security_guards" on security_guards;
create policy "pengurus read write security_guards" on security_guards
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

drop policy if exists "pengurus read write security_shifts" on security_shifts;
create policy "pengurus read write security_shifts" on security_shifts
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

-- Short shared-secret PIN a guard enters on the public check-in/patrol
-- pages (/security/checkin, /security/patroli) to identify themselves —
-- no login system for guards, same tradeoff as the public "Bayar IPL"
-- claim form (paymentClaim.ts): low-stakes identity check on an
-- unauthenticated page, not a real auth boundary, so plaintext is fine.
-- Pengurus sets/shares it per guard from /security.
alter table security_guards add column if not exists pin text;

-- Photo check-in (Absen Kehadiran) — a guard's proof of presence for one
-- of their own scheduled shifts, submitted from the public
-- /security/checkin page (no login; identified by guard + pin) via the
-- admin client, same pattern as paymentClaim.ts. Lands as "pending" and
-- only counts once a pengurus confirms it — same status flow as
-- payments.status, checked from /security/kehadiran. shift_type excludes
-- 'off' — nothing to check into on a day off.
create table if not exists security_checkins (
  id uuid primary key default gen_random_uuid(),
  guard_id uuid not null references security_guards(id) on delete cascade,
  shift_date date not null,
  shift_type text not null check (shift_type in ('pagi', 'malam')),
  checked_in_at timestamptz not null default now(),
  photo_path text not null,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'rejected')),
  confirmed_by text,                -- email of the pengurus who confirmed/rejected
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (guard_id, shift_date, shift_type)
);

create index if not exists security_checkins_date_idx on security_checkins (shift_date);

-- Daily patrol report (Laporan Patroli) — one per guard per shift, same
-- public/no-login submission path as security_checkins above (via
-- /security/patroli). Purely informational for pengurus (no confirm/
-- reject queue like checkins — it isn't attendance proof, just context
-- pengurus reads alongside Kehadiran when deciding bonus/insentif).
create table if not exists security_patrols (
  id uuid primary key default gen_random_uuid(),
  guard_id uuid not null references security_guards(id) on delete cascade,
  shift_date date not null,
  shift_type text not null check (shift_type in ('pagi', 'malam')),
  report text not null,
  photo_path text,
  submitted_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (guard_id, shift_date, shift_type)
);

create index if not exists security_patrols_date_idx on security_patrols (shift_date);

-- When the guard took the photo (or pressed Kirim, for a patrol with no
-- photo) on their phone — vs checked_in_at/submitted_at, when the row
-- reached the server. The Android security app (mobile/) queues
-- submissions while offline, so these can be hours apart. Phone clock, so
-- informational rather than proof; null for web submissions.
alter table security_checkins add column if not exists captured_at timestamptz;
alter table security_patrols add column if not exists captured_at timestamptz;

alter table security_checkins enable row level security;
alter table security_patrols enable row level security;

-- Pengurus-only reads (same as security_shifts) — writes only ever happen
-- server-side via the admin client (public submission) or pengurus
-- confirm/reject actions, both of which bypass RLS or already check
-- is_pengurus() in the server action itself, so there's no "with check"
-- write policy needed here for the authenticated role.
drop policy if exists "pengurus read security_checkins" on security_checkins;
create policy "pengurus read security_checkins" on security_checkins
  for select to authenticated using (is_pengurus());

-- Confirm/reject on /security/kehadiran (migration 2026-10-13_security_checkins_update_policy).
drop policy if exists "pengurus update security_checkins" on security_checkins;
create policy "pengurus update security_checkins" on security_checkins
  for update to authenticated using (is_pengurus()) with check (is_pengurus());

drop policy if exists "pengurus read security_patrols" on security_patrols;
create policy "pengurus read security_patrols" on security_patrols
  for select to authenticated using (is_pengurus());

-- Private buckets for check-in/patrol photos — same treatment as
-- bukti-transfer/bukti-pengeluaran: no public read policy, service-role
-- only, pengurus views via signed URLs from /security/kehadiran.
insert into storage.buckets (id, name, public)
values ('bukti-kehadiran', 'bukti-kehadiran', false)
on conflict (id) do nothing;

-- Alert Sekuriti (migration 2026-11-19_security_alerts).
-- Alert Sekuriti: a resident (pengurus only for now) sends a message +
-- optional photo from /security, and the Android security app (mobile/)
-- picks it up by polling /api/security/alerts, vibrates and shows it
-- full-screen until a guard taps "Saya Tangani".
--
-- status: open → acknowledged (a guard took it, from the app) →
-- resolved (pengurus closed it on /security).
-- Writes only go through the service-role client (server actions on
-- /security and the app's /api/security/alerts routes), so the only RLS
-- policy is a pengurus read. Photos live in the existing private
-- bukti-kehadiran bucket under alert/.

create table if not exists security_alerts (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references auth.users(id) on delete set null,
  household_id uuid references households(id) on delete set null,
  message text not null,
  photo_path text,
  status text not null default 'open'
    check (status in ('open', 'acknowledged', 'resolved')),
  acknowledged_at timestamptz,
  acknowledged_by uuid references security_guards(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists security_alerts_created_idx on security_alerts (created_at desc);
create index if not exists security_alerts_status_idx on security_alerts (status);

alter table security_alerts enable row level security;

drop policy if exists "pengurus read security_alerts" on security_alerts;
create policy "pengurus read security_alerts" on security_alerts
  for select to authenticated using (is_pengurus());

-- Marks one household's IPL for one month as not owed at all — e.g. a
-- doorprize/reward month — distinct from both "Lunas" (payments row,
-- confirmed) and "Belum Bayar" (no payments row): a household+period found
-- here is simply not expected to pay, so it's excluded from
-- /api/unpaid-months (Catat Pembayaran and the public "Bayar IPL" form
-- both stop offering it) and shown as a separate gray state everywhere
-- else Lunas/Belum Bayar is displayed. Same unique-period shape as
-- payments, but deliberately its own table rather than a payments.status
-- value — an exemption has no amount/kas_type/receipt, and must coexist
-- independently of whatever a household's real payment history says.
create table if not exists ipl_exemptions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id) on delete cascade,
  period_year int not null,
  period_month int not null check (period_month between 1 and 12),
  note text,
  created_by text,                 -- email of the pengurus who set it
  created_at timestamptz not null default now(),
  unique (household_id, period_year, period_month)
);

create index if not exists ipl_exemptions_period_idx on ipl_exemptions (period_year, period_month);

alter table ipl_exemptions enable row level security;

-- Same read/write split as payments: pengurus manage it, a warga can only
-- read their own household's exemptions (so their own dashboard/report can
-- show the gray "free" state instead of Belum Bayar).
drop policy if exists "authenticated read ipl_exemptions" on ipl_exemptions;
create policy "authenticated read ipl_exemptions" on ipl_exemptions
  for select to authenticated using (
    is_pengurus() or household_id = my_household_id()
drop policy if exists "pengurus write ipl_exemptions" on ipl_exemptions;
create policy "pengurus write ipl_exemptions" on ipl_exemptions
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

-- Full two-way WhatsApp conversation log for the Percakapan panel on
-- /humas. "out" rows are written when Kirim Pesan WhatsApp actually sends
-- (see humas/actions.ts); "in" rows arrive via Wablas's own incoming-
-- message webhook (api/webhooks/wablas/route.ts), which you configure on
-- the Wablas dashboard under Device > Setting > Webhook Receive, pointed
-- at that route's URL with ?token=<WABLAS_WEBHOOK_SECRET>. Only covers
-- messages that actually go through Wablas specifically — a send routed
-- through Fonnte (see Layanan WhatsApp) never reaches this table on the
-- "out" side, and can never get an "in" reply captured either, since
-- that's a different WhatsApp number/account entirely. Wablas's docs
-- don't spell out this webhook's exact field names, so `raw` always keeps
-- the full payload — a wrong guess in the parsed columns is fixable later
-- by reparsing `raw` instead of having silently lost the data.
create table if not exists wa_messages (
  id uuid primary key default gen_random_uuid(),
  direction text not null check (direction in ('in', 'out')),
  phone text not null,             -- sender (in) / recipient (out); group JID for group messages
  is_group boolean not null default false,
  message text,
  message_type text,               -- text/image/document/... — best-effort from the payload
  wablas_message_id text,
  sent_by text,                    -- actor_email, "out" rows only
  raw jsonb,
  created_at timestamptz not null default now()
);

-- Delivery status for "out" rows (pending/sent/delivered/read/failed, per
-- Wablas's tracking webhook — api/webhooks/wablas-tracking/route.ts,
-- configured separately from the incoming-message webhook above, via
-- "Change Device Tracking URL" on the Wablas dashboard/API). Null means
-- either an "in" row (status doesn't apply) or an "out" row sent before
-- this column existed / whose id the tracking webhook hasn't matched yet
-- — the UI falls back to a generic "Terkirim" in that case.
alter table wa_messages add column if not exists status text;

create index if not exists wa_messages_phone_idx on wa_messages (phone);
create index if not exists wa_messages_created_idx on wa_messages (created_at);
create index if not exists wa_messages_wablas_message_id_idx
  on wa_messages (wablas_message_id) where wablas_message_id is not null;

alter table wa_messages enable row level security;

-- Internal, pengurus-only — same treatment as activity_log.
drop policy if exists "pengurus all wa_messages" on wa_messages;
create policy "pengurus all wa_messages" on wa_messages
  for all to authenticated using (is_pengurus()) with check (is_pengurus());

-- Alert Sekuriti push tokens (migration 2026-11-19_security_push_tokens).
-- Expo push tokens of the phones running the Android security app
-- (mobile/), registered via /api/security/push-token on app start. When a
-- resident sends an Alert Sekuriti, every token here gets a push — so the
-- alert arrives even when the app is closed. Tokens Expo reports as
-- DeviceNotRegistered (app uninstalled) are deleted on send.
-- Service-role only: no RLS policy, nothing reads this from the browser.

create table if not exists security_push_tokens (
  token text primary key,
  device_name text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

alter table security_push_tokens enable row level security;

-- Absen masuk/pulang + multiple patrols (migration 2026-11-20_security_masuk_pulang_multi_patrol).
--
-- 1. Absen twice per shift: security_checkins gets checkin_type
--    ('masuk' at the start of the shift, 'pulang' at the end). Existing
--    rows become 'masuk'. One of each per guard per shift.
-- 2. Patroli any number of times per shift: the one-per-shift unique
--    constraint on security_patrols is dropped. client_id (the app's own
--    queue id) is unique instead, so a resend after a lost reply can't
--    insert the same report twice.

alter table security_checkins
  add column if not exists checkin_type text not null default 'masuk';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'security_checkins_checkin_type_check'
  ) then
    alter table security_checkins
      add constraint security_checkins_checkin_type_check
      check (checkin_type in ('masuk', 'pulang'));
  end if;
end $$;

-- Drop the old one-per-shift unique constraints (whatever they're named),
-- i.e. any unique constraint on exactly (guard_id, shift_date, shift_type).
do $$
declare
  r record;
begin
  for r in
    select c.conrelid::regclass as tbl, c.conname
    from pg_constraint c
    where c.contype = 'u'
      and c.conrelid in ('security_checkins'::regclass, 'security_patrols'::regclass)
      and (
        select array_agg(a.attname::text order by a.attname)
        from unnest(c.conkey) k
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k
      ) = array['guard_id', 'shift_date', 'shift_type']
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;

create unique index if not exists security_checkins_guard_shift_type_key
  on security_checkins (guard_id, shift_date, shift_type, checkin_type);

alter table security_patrols add column if not exists client_id text;
create unique index if not exists security_patrols_client_id_key
  on security_patrols (client_id);
create index if not exists security_patrols_guard_shift_idx
  on security_patrols (guard_id, shift_date, shift_type);

-- Absen-only guards, Rahmat, Patroli 1–3 (migration 2026-11-21_security_rahmat_patrol_slots).
--
-- 1. security_guards.needs_patrol: guards who only absen (no Laporan
--    Patroli in the app). Everyone so far patrols; Rahmat doesn't.
-- 2. Add Rahmat (absen only). Set his PIN afterwards on
--    /security/kehadiran (PIN Security → Ubah PIN).
-- 3. Patroli 1, 2, 3 per shift: security_patrols.patrol_no, one row per
--    slot per guard per shift. Existing rows are numbered by time. The
--    max of 3 is enforced by the app/server (older shifts may have more).

alter table security_guards
  add column if not exists needs_patrol boolean not null default true;

insert into security_guards (name, needs_patrol, is_active)
select 'Rahmat', false, true
where not exists (
  select 1 from security_guards where lower(trim(name)) = 'rahmat'
);

alter table security_patrols add column if not exists patrol_no smallint;

with numbered as (
  select id,
         row_number() over (
           partition by guard_id, shift_date, shift_type
           order by coalesce(captured_at, submitted_at), id
         ) as n
  from security_patrols
)
update security_patrols p
set patrol_no = numbered.n
from numbered
where p.id = numbered.id and p.patrol_no is null;

alter table security_patrols alter column patrol_no set not null;

create unique index if not exists security_patrols_slot_key
  on security_patrols (guard_id, shift_date, shift_type, patrol_no);

-- Absen counts on arrival, no confirmation (migration 2026-11-21_security_checkins_auto_confirm).
-- Pengurus no longer confirm absen: every check-in counts as soon as it
-- arrives (the server now saves new ones as 'confirmed'). This confirms
-- the ones still waiting and makes 'confirmed' the default. Pengurus can
-- still Tolak a clearly wrong absen from Riwayat Kehadiran.

update security_checkins set status = 'confirmed' where status = 'pending';

alter table security_checkins alter column status set default 'confirmed';

-- Tukar shift (migration 2026-11-22_security_shift_swap).
-- Tukar shift: a guard working a shift that isn't theirs on the schedule
-- picks, in the app, which colleague they're covering ("Ganti Shift").
-- Every absen and patrol for that shift then records who was replaced, so
-- pengurus see "menggantikan X" / "digantikan Y" instead of a missed shift.

alter table security_checkins
  add column if not exists replaces_guard_id uuid references security_guards(id) on delete set null;

alter table security_patrols
  add column if not exists replaces_guard_id uuid references security_guards(id) on delete set null;

-- Patroli photos 2–5 (migration 2026-11-22_security_patrol_photos).
-- Each Laporan Patroli needs 5 photos. Photo 1 stays in
-- security_patrols.photo_path (so older reports keep working); photos 2–5
-- go here, one row per photo. The app uploads them one by one after the
-- report itself, so (patrol_id, position) is unique — a resend after a lost
-- reply just finds the row already there. Same private bucket
-- (bukti-kehadiran), service-role writes only, pengurus read.

create table if not exists security_patrol_photos (
  id uuid primary key default gen_random_uuid(),
  patrol_id uuid not null references security_patrols(id) on delete cascade,
  position smallint not null check (position between 2 and 5),
  photo_path text not null,
  captured_at timestamptz,
  created_at timestamptz not null default now(),
  unique (patrol_id, position)
);

alter table security_patrol_photos enable row level security;

drop policy if exists "pengurus read security_patrol_photos" on security_patrol_photos;
create policy "pengurus read security_patrol_photos" on security_patrol_photos
  for select to authenticated using (is_pengurus());

-- Laporan on Absen Pulang (migration 2026-11-23_security_checkin_report).
-- Absen Pulang now carries a short end-of-shift report (Laporan) written
-- by the guard in the app. Null for absen masuk and older absen.

alter table security_checkins add column if not exists report text;

-- Absen-masuk-only guards (migration 2026-11-29_security_masuk_only).
-- security_guards.masuk_only: guards who only do Absen Masuk — no Absen
-- Pulang, no patrols, and no shift on the schedule to check against (so
-- the app doesn't ask them to Ganti Shift). Rahmat is the first.

alter table security_guards
  add column if not exists masuk_only boolean not null default false;

update security_guards
set masuk_only = true, needs_patrol = false
where lower(trim(name)) = 'rahmat';

export type Household = {
  id: string;
  unit_no: string;
  name: string;
  phone: string | null;
  phone_pasangan: string | null;
  alt_names: string | null;
  is_active: boolean;
  login_invite_sent_at: string | null;
  created_at: string;
};

export type KasType = "tunai" | "bri";

export const KAS_LABELS: Record<KasType, string> = {
  tunai: "Petty Cash",
  bri: "Kas BRI",
};

export type Payment = {
  id: string;
  household_id: string;
  period_year: number;
  period_month: number;
  amount: number;
  paid_date: string;
  note: string | null;
  recorded_by: string | null;
  status: "pending" | "confirmed";
  receipt_path: string | null;
  kas_type: KasType;
  // Pulls this payment out of every Lunas/total calculation without
  // deleting it — see the excluded column comment in schema.sql.
  excluded: boolean;
  created_at: string;
};

// One household's IPL for one month marked as not owed at all (e.g. a
// doorprize/reward month) — neither "Lunas" nor "Belum Bayar", see
// ipl_exemptions comment in schema.sql.
export type IplExemption = {
  id: string;
  household_id: string;
  period_year: number;
  period_month: number;
  note: string | null;
  created_by: string | null;
  created_at: string;
};

// Other income from residents beyond the recurring monthly IPL — one-off
// contributions tied to a specific event (e.g. "Sumbangan Agustus 2026").
// Either household_id or source_name is set — household_id for a resident,
// source_name for a contribution from outside any household (e.g.
// "Sumbangan Developer").
export type Contribution = {
  id: string;
  household_id: string | null;
  source_name: string | null;
  event_name: string;
  amount: number;
  contribution_date: string;
  note: string | null;
  recorded_by: string | null;
  kas_type: KasType;
  // Pulls this contribution out of Total Terkumpul/Kas Saat Ini without
  // deleting it — see payments.excluded / contributions.excluded in
  // schema.sql.
  excluded: boolean;
  created_at: string;
};

export type Expense = {
  id: string;
  expense_date: string;
  description: string;
  amount: number;
  recorded_by: string | null;
  kas_type: KasType;
  status: "draft" | "released";
  receipt_path: string | null;
  created_at: string;
};

export const EXPENSE_STATUS_LABELS: Record<Expense["status"], string> = {
  draft: "Draft",
  released: "Dirilis",
};

// direction 'bri_to_tunai' = cash withdrawn from bank BRI into petty cash;
// 'tunai_to_bri' = petty cash deposited back into the bank.
export type CashTransfer = {
  id: string;
  transfer_date: string;
  amount: number;
  direction: "bri_to_tunai" | "tunai_to_bri";
  note: string | null;
  recorded_by: string | null;
  created_at: string;
};

// Two-way WhatsApp conversation log for the Percakapan panel on /humas —
// "out" rows come from Kirim Pesan WhatsApp (humas/actions.ts), "in" rows
// from Wablas's incoming-message webhook (api/webhooks/wablas/route.ts).
// See the wa_messages comment in supabase/schema.sql for the full story.
export type WaMessage = {
  id: string;
  direction: "in" | "out";
  phone: string;
  is_group: boolean;
  message: string | null;
  message_type: string | null;
  wablas_message_id: string | null;
  sent_by: string | null;
  // Real delivery status from Wablas's tracking webhook (pending/sent/
  // delivered/read/...) — null until that webhook matches this row, or
  // for "in" rows where it doesn't apply. See WA_STATUS_LABELS.
  status: string | null;
  created_at: string;
};

// Wablas's tracking webhook uses its own status vocabulary — mapped to
// Indonesian for the Percakapan panel. An unrecognized value (a status
// Wablas added since this was written) falls back to showing it as-is
// rather than hiding it.
export const WA_STATUS_LABELS: Record<string, string> = {
  pending: "Menunggu",
  sent: "Terkirim",
  delivered: "Diterima",
  read: "Dibaca",
  cancel: "Dibatalkan",
  reject: "Ditolak",
  failed: "Gagal",
};

// Loans (hutang) the kas has extended to personnel, and their
// repayments — 'pinjam' increases what they owe, 'bayar' reduces it.
export type PersonnelLoan = {
  id: string;
  person_name: string;
  amount: number;
  transaction_type: "pinjam" | "bayar";
  transaction_date: string;
  kas_type: KasType;
  // false only for a backfilled loan that predates this app's tracking —
  // the cash already left the kas before any opening balance/expense was
  // recorded here, so it's excluded from the Kas Tunai/BRI calculation to
  // avoid double-subtracting it.
  affects_kas: boolean;
  note: string | null;
  recorded_by: string | null;
  created_at: string;
};

export type SecurityGuard = {
  id: string;
  name: string;
  phone: string | null;
  // Shared-secret PIN for the security app — see the security_guards.pin
  // comment in schema.sql. Null until a pengurus sets one, which blocks
  // that guard from logging in until then.
  pin: string | null;
  is_active: boolean;
  // False for absen-only guards (no Laporan Patroli in the app).
  needs_patrol: boolean;
  // Only Absen Masuk — no Absen Pulang, no patrols, no schedule (Rahmat).
  masuk_only: boolean;
  created_at: string;
};

export type ShiftType = "pagi" | "malam" | "off";

export const SHIFT_LABELS: Record<ShiftType, string> = {
  pagi: "Pagi",
  malam: "Malam",
  off: "OFF",
};

// 07.00–19.00 / 19.00–07.00, per the source Jadwal Security spreadsheet.
export const SHIFT_HOURS: Record<ShiftType, number> = {
  pagi: 12,
  malam: 12,
  off: 0,
};

export type SecurityShift = {
  id: string;
  guard_id: string;
  shift_date: string;
  shift_type: ShiftType;
  note: string | null;
  recorded_by: string | null;
  created_at: string;
};

// shift_type here is always "pagi" | "malam" — nothing to check into on
// an OFF day.
export type CheckinStatus = "pending" | "confirmed" | "rejected";

export const CHECKIN_STATUS_LABELS: Record<CheckinStatus, string> = {
  pending: "Menunggu",
  confirmed: "Dikonfirmasi",
  rejected: "Ditolak",
};

export type CheckinType = "masuk" | "pulang";
export const CHECKIN_TYPE_LABELS: Record<CheckinType, string> = {
  masuk: "Absen Masuk",
  pulang: "Absen Pulang",
};

export type SecurityCheckin = {
  id: string;
  guard_id: string;
  shift_date: string;
  shift_type: "pagi" | "malam";
  checked_in_at: string;
  captured_at: string | null;
  photo_path: string;
  status: CheckinStatus;
  // Absen at the start (masuk) or end (pulang) of the shift.
  checkin_type: CheckinType;
  // Tukar shift: the colleague whose scheduled shift this covers.
  replaces_guard_id: string | null;
  // End-of-shift report, written with Absen Pulang.
  report: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  created_at: string;
};

export type SecurityPatrol = {
  id: string;
  guard_id: string;
  shift_date: string;
  shift_type: "pagi" | "malam";
  report: string;
  photo_path: string | null;
  submitted_at: string;
  captured_at: string | null;
  // The app's queue id, so a resend after a lost reply isn't saved twice.
  client_id: string | null;
  // Patroli 1, 2 or 3 of the guard's shift.
  patrol_no: number;
  // Tukar shift: the colleague whose scheduled shift this covers.
  replaces_guard_id: string | null;
  created_at: string;
};

export type Settings = {
  id: number;
  monthly_amount: number;
  opening_balance_bri: number;
  opening_balance_tunai: number;
  whatsapp_provider: "fonnte" | "wablas" | "manual" | "off";
  whatsapp_bot_enabled: boolean;
  updated_at: string;
};

export const MONTH_NAMES = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

// Bayar IPL only started tracking dues from Agustus 2026, so Jan–Jul 2026
// are never offered for payment (paid or not) — collection for those
// months predates this system. Other years use the full Jan–Dec range.
export function iplFirstMonth(year: number): number {
  return year === 2026 ? 8 : 1;
}

// Sorts unit_no by its numeric block first (8, 9, 18, 19, ...) then its
// letter suffix (A, B, ...) — plain text order would put "18A" before "8A".
function unitSortKey(unitNo: string): [number, string] {
  const m = unitNo.match(/^(\d+)([A-Za-z]*)$/);
  if (!m) return [Number.MAX_SAFE_INTEGER, unitNo];
  return [parseInt(m[1], 10), m[2]];
}

export function compareUnitNo(a: string, b: string): number {
  const [aNum, aSuffix] = unitSortKey(a);
  const [bNum, bSuffix] = unitSortKey(b);
  return aNum - bNum || aSuffix.localeCompare(bSuffix);
}

export function formatRupiah(amount: number): string {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(amount);
}

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getCurrentUser, SECURITY_ALERT_SENDERS, SECURITY_KEHADIRAN_ACCESS } from "@/lib/auth";
import ScrollRight from "@/components/ScrollRight";
import SubmitButton from "@/components/SubmitButton";
import { generateNextMonth, resolveSecurityAlert } from "./actions";
import AlertForm from "./AlertForm";
import { buktiHref } from "@/lib/bukti";
import type { SecurityGuard, SecurityShift, ShiftType } from "@/lib/types";
import { MONTH_NAMES, SHIFT_LABELS, SHIFT_HOURS } from "@/lib/types";
import { ABSEN_TRACKING_START, guardRank } from "@/lib/securityApp";
import { buildWaMeUrl } from "@/lib/waMe";

// Only 2026 has a schedule so far — swap this back to a free year input
// once other years exist, same as YEAR in report/page.tsx.
const YEAR = 2026;

// The schedule starts at Oktober 2026 (the new roster from
// Jadwal_Security_Oktober2026.pdf); the older Jan–Sep rows were removed,
// so earlier months aren't offered in the filter.
const FIRST_MONTH = 10;

// Attendance color for a scheduled Pagi/Malam cell (Pengurus Keamanan):
// cell background + a small marker so it reads without color too.
type AbsenState = "both" | "masuk" | "pulang" | "swap" | "none" | null;
const ABSEN_STYLE: Record<Exclude<AbsenState, null>, { cell: string; mark: string; text: string; title: string }> = {
  both: { cell: "bg-emerald-100", mark: "✓✓", text: "text-emerald-700", title: "Absen masuk & pulang" },
  masuk: { cell: "bg-amber-100", mark: "M", text: "text-amber-700", title: "Hanya absen masuk" },
  pulang: { cell: "bg-sky-100", mark: "P", text: "text-sky-700", title: "Hanya absen pulang" },
  swap: { cell: "bg-violet-50", mark: "⇄", text: "text-violet-700", title: "Digantikan rekan (tukar shift)" },
  none: { cell: "bg-red-50", mark: "✕", text: "text-red-600", title: "Tidak absen" },
};

// Patroli view: one square per Patroli 1–3 of a shift.
const PATROL_STYLE = {
  done: { cell: "bg-emerald-500", title: "Sudah patroli" },
  missed: { cell: "bg-red-300", title: "Tidak patroli" },
  pending: { cell: "bg-gray-200", title: "Belum / akan datang" },
} as const;

// Pagi = sun, Malam = moon; OFF stays as text. The label is kept for
// screen readers and the hover title.
function ShiftMark({ type }: { type: ShiftType | null }) {
  if (!type) return <>·</>;
  if (type === "off") return <>{SHIFT_LABELS.off}</>;
  const label = SHIFT_LABELS[type];
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      role="img"
      aria-label={label}
      className="inline-block shrink-0 align-[-2px]"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <title>{label}</title>
      {type === "pagi" ? (
        <>
          <circle cx="12" cy="12" r="4" fill="currentColor" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
        </>
      ) : (
        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" fill="currentColor" />
      )}
    </svg>
  );
}

const SHIFT_BADGE: Record<ShiftType, string> = {
  pagi: "bg-amber-50 text-amber-700",
  malam: "bg-indigo-50 text-indigo-700",
  off: "text-gray-300",
};

export default async function SecurityPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; error?: string; view?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const isPengurus = user.role === "pengurus";
  const canAlert = isPengurus && SECURITY_ALERT_SENDERS.includes(user.email);
  const canKehadiran = isPengurus && SECURITY_KEHADIRAN_ACCESS.includes(user.email);

  const sp = await searchParams;
  const { error } = sp;
  // Schedule view: absen marks (default) or Patroli 1–3 per shift —
  // Pengurus Keamanan only, like the attendance colors.
  const view: "absen" | "patroli" = canKehadiran && sp.view === "patroli" ? "patroli" : "absen";
  const now = new Date();
  const month = Math.max(
    FIRST_MONTH,
    Math.min(
      12,
      Number(sp.month) ||
        (now.getFullYear() === YEAR ? now.getMonth() + 1 : FIRST_MONTH)
    )
  );

  const daysInMonth = new Date(YEAR, month, 0).getDate();
  const monthStr = String(month).padStart(2, "0");
  const rangeStart = `${YEAR}-${monthStr}-01`;
  const rangeEnd = `${YEAR}-${monthStr}-${String(daysInMonth).padStart(2, "0")}`;

  // security_guards/security_shifts are pengurus-only under RLS. Warga
  // only get the schedule and Kontak Security, so they read via the admin
  // client (same tradeoff as /denah) with an explicit column list that
  // leaves out the guards' PIN; check-in/patrol data stays pengurus-only.
  const supabase = isPengurus ? await createClient() : createAdminClient();
  const [{ data: guards }, { data: shifts }, { data: checkins }, { data: patrols }] =
    await Promise.all([
      supabase
        .from("security_guards")
        .select(isPengurus ? "*" : "id, name, phone, is_active, created_at")
        .eq("is_active", true)
        .order("created_at")
        .returns<SecurityGuard[]>(),
      supabase
        .from("security_shifts")
        .select("*")
        .gte("shift_date", rangeStart)
        .lte("shift_date", rangeEnd)
        .returns<SecurityShift[]>(),
      isPengurus
        ? supabase
            .from("security_checkins")
            .select("guard_id, status, checkin_type, shift_date, shift_type, replaces_guard_id")
            .gte("shift_date", rangeStart)
            .lte("shift_date", rangeEnd)
            .returns<
              {
                guard_id: string;
                status: "pending" | "confirmed" | "rejected";
                checkin_type: "masuk" | "pulang" | null;
                shift_date: string;
                shift_type: "pagi" | "malam";
                replaces_guard_id: string | null;
              }[]
            >()
        : { data: null },
      isPengurus
        ? supabase
            .from("security_patrols")
            .select("guard_id, shift_date, shift_type, patrol_no")
            .gte("shift_date", rangeStart)
            .lte("shift_date", rangeEnd)
            .returns<
              {
                guard_id: string;
                shift_date: string;
                shift_type: "pagi" | "malam";
                patrol_no: number;
              }[]
            >()
        : { data: null },
    ]);

  // Alert Sekuriti — SECURITY_ALERT_SENDERS only for now.
  type AlertRow = {
    id: string;
    message: string;
    photo_path: string | null;
    status: "open" | "acknowledged" | "resolved";
    created_at: string;
    acknowledged_at: string | null;
    households: { unit_no: string } | null;
    security_guards: { name: string } | null;
  };
  const { data: alerts } = canAlert
    ? await supabase
        .from("security_alerts")
        .select(
          "id, message, photo_path, status, created_at, acknowledged_at, households(unit_no), security_guards(name)"
        )
        .order("created_at", { ascending: false })
        .limit(10)
        .returns<AlertRow[]>()
    : { data: null };

  // Stable sort, so unlisted guards keep their created_at order.
  guards?.sort((a, b) => guardRank(a.name) - guardRank(b.name));

  const shiftMap = new Map<string, ShiftType>();
  const autoGenerated = new Set<string>();
  (shifts ?? []).forEach((s) => {
    const key = `${s.guard_id}-${s.shift_date}`;
    shiftMap.set(key, s.shift_type);
    if (s.note?.startsWith("Auto-generated")) autoGenerated.add(key);
  });

  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate()
  ).padStart(2, "0")}`;

  const days = Array.from({ length: daysInMonth }, (_, i) => {
    const date = new Date(YEAR, month - 1, i + 1);
    const dateStr = `${YEAR}-${monthStr}-${String(i + 1).padStart(2, "0")}`;
    return {
      date,
      dateStr,
      dayName: date.toLocaleDateString("id-ID", { weekday: "short" }),
      isPast: dateStr < todayStr,
      isToday: dateStr === todayStr,
    };
  });

  // Absen per scheduled shift, for the schedule's attendance colors —
  // Pengurus Keamanan only (attendance is restricted). Rejected absen
  // don't count; ones waiting for confirmation do.
  const absenMap = new Map<string, { masuk: boolean; pulang: boolean }>();
  // `${replacedGuard}-${date}-${type}` → the guard who covered that shift.
  const replacedBy = new Map<string, string>();
  if (canKehadiran) {
    (checkins ?? []).forEach((c) => {
      if (c.status === "rejected") return;
      const key = `${c.guard_id}-${c.shift_date}-${c.shift_type}`;
      const entry = absenMap.get(key) ?? { masuk: false, pulang: false };
      entry[c.checkin_type === "pulang" ? "pulang" : "masuk"] = true;
      absenMap.set(key, entry);
      // Tukar shift: remember who covered the colleague's shift.
      if (c.replaces_guard_id) {
        replacedBy.set(`${c.replaces_guard_id}-${c.shift_date}-${c.shift_type}`, c.guard_id);
      }
    });
  }
  const guardName = new Map((guards ?? []).map((g) => [g.id, g.name]));
  // Absen-masuk-only guards (Rahmat): masuk alone is a complete day.
  const masukOnly = new Set((guards ?? []).filter((g) => g.masuk_only).map((g) => g.id));
  const absenState = (
    guardId: string,
    date: string,
    type: ShiftType | null,
    isPast: boolean
  ): AbsenState => {
    if (!canKehadiran) return null;
    if (type !== "pagi" && type !== "malam") {
      // Not scheduled that day (OFF), but absen anyway — e.g. swapped
      // shifts with a colleague. Never "Tidak absen" here.
      const p = absenMap.get(`${guardId}-${date}-pagi`);
      const m = absenMap.get(`${guardId}-${date}-malam`);
      if (!p && !m) return null;
      const masuk = !!(p?.masuk || m?.masuk);
      const pulang = !!(p?.pulang || m?.pulang);
      if (masuk && masukOnly.has(guardId)) return "both";
      return masuk && pulang ? "both" : masuk ? "masuk" : "pulang";
    }
    const a = absenMap.get(`${guardId}-${date}-${type}`);
    if (a?.masuk && (a.pulang || masukOnly.has(guardId))) return "both";
    if (a?.masuk) return "masuk";
    if (a?.pulang) return "pulang";
    if (replacedBy.has(`${guardId}-${date}-${type}`)) return "swap";
    return isPast && date >= ABSEN_TRACKING_START ? "none" : null;
  };

  // Patroli 1–3 done per `${guard}-${date}-${type}`, for the Patroli view.
  const patrolMap = new Map<string, Set<number>>();
  (patrols ?? []).forEach((p) => {
    const key = `${p.guard_id}-${p.shift_date}-${p.shift_type}`;
    const set = patrolMap.get(key) ?? new Set<number>();
    set.add(p.patrol_no);
    patrolMap.set(key, set);
  });
  // Guards who never patrol (Rahmat) get no squares.
  const noPatrol = new Set(
    (guards ?? []).filter((g) => g.needs_patrol === false || g.masuk_only).map((g) => g.id)
  );
  const patrolState = (
    guardId: string,
    date: string,
    type: ShiftType | null
  ): Set<number> | null => {
    if (view !== "patroli" || noPatrol.has(guardId)) return null;
    if (type === "pagi" || type === "malam") {
      return patrolMap.get(`${guardId}-${date}-${type}`) ?? new Set<number>();
    }
    // OFF day but patrolled anyway (tukar shift) — show whichever shift.
    const p = patrolMap.get(`${guardId}-${date}-pagi`);
    const m = patrolMap.get(`${guardId}-${date}-malam`);
    if (!p && !m) return null;
    return (p?.size ?? 0) >= (m?.size ?? 0) ? p! : m!;
  };

  const rows = (guards ?? []).map((g) => {
    const cells = days.map((d) => {
      const key = `${g.id}-${d.dateStr}`;
      const type = shiftMap.get(key) ?? null;
      return {
        type,
        auto: autoGenerated.has(key),
        isPast: d.isPast,
        isToday: d.isToday,
        date: d.dateStr,
        absen: absenState(g.id, d.dateStr, type, d.isPast),
        patrols: patrolState(g.id, d.dateStr, type),
        replacedBy:
          type === "pagi" || type === "malam"
            ? guardName.get(replacedBy.get(`${g.id}-${d.dateStr}-${type}`) ?? "") ?? null
            : null,
      };
    });
    const totals = cells.reduce(
      (acc, c) => {
        if (c.type) acc[c.type] += 1;
        return acc;
      },
      { pagi: 0, malam: 0, off: 0 } as Record<ShiftType, number>
    );
    const totalJam = totals.pagi * SHIFT_HOURS.pagi + totals.malam * SHIFT_HOURS.malam;
    return { guard: g, cells, totals, totalJam };
  });

  // Kehadiran & Patroli summary, per guard, for the same month as the
  // schedule above — this is the raw material for deciding bonus/
  // insentif (attendance rate vs. scheduled shifts, plus how many patrol
  // reports came in), not a bonus calculation itself: pengurus reads
  // this and decides, nothing here computes a payout figure.
  const checkinCounts = new Map<
    string,
    { pending: number; confirmed: number; rejected: number }
  >();
  // Attendance counts absen masuk (once per shift); confirmed absen
  // pulang is tallied separately.
  const pulangCounts = new Map<string, number>();
  (checkins ?? []).forEach((c) => {
    if (c.checkin_type === "pulang") {
      if (c.status === "confirmed") {
        pulangCounts.set(c.guard_id, (pulangCounts.get(c.guard_id) ?? 0) + 1);
      }
      return;
    }
    const entry = checkinCounts.get(c.guard_id) ?? {
      pending: 0,
      confirmed: 0,
      rejected: 0,
    };
    entry[c.status]++;
    checkinCounts.set(c.guard_id, entry);
  });

  const patrolCounts = new Map<string, number>();
  (patrols ?? []).forEach((p) => {
    patrolCounts.set(p.guard_id, (patrolCounts.get(p.guard_id) ?? 0) + 1);
  });

  const summaryRows = rows.map(({ guard, totals }) => {
    const scheduledShifts = totals.pagi + totals.malam;
    const counts = checkinCounts.get(guard.id) ?? {
      pending: 0,
      confirmed: 0,
      rejected: 0,
    };
    const attendanceRate =
      scheduledShifts > 0 ? Math.round((counts.confirmed / scheduledShifts) * 100) : null;
    return {
      guard,
      scheduledShifts,
      ...counts,
      attendanceRate,
      pulangCount: pulangCounts.get(guard.id) ?? 0,
      patrolCount: patrolCounts.get(guard.id) ?? 0,
    };
  });

  const periodLabel = `${MONTH_NAMES[month - 1]} ${YEAR}`;

  // Kontak Security — every active guard with a phone on file, tagged with
  // today's shift when the month being viewed is the current one (the
  // shifts query above only covers that month).
  const contacts = (guards ?? [])
    .filter((g) => g.phone)
    .map((g) => ({
      guard: g,
      todayShift: shiftMap.get(`${g.id}-${todayStr}`) ?? null,
    }));

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
        <div>
          <h1 className="text-lg font-semibold text-gray-900">
            Jadwal Security {periodLabel}
          </h1>
          <p className="text-xs text-gray-400 mt-1">
            <span className="text-amber-600"><ShiftMark type="pagi" /></span> Pagi 07.00–19.00 ·{" "}
            <span className="text-indigo-600"><ShiftMark type="malam" /></span> Malam 19.00–07.00 · OFF: tidak bertugas
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(canKehadiran || canAlert) && (
            <a
              href="/panduan-pengurus-keamanan"
              className="text-sm text-blue-600 hover:underline"
            >
              Panduan
            </a>
          )}
          {canKehadiran && (
            <a
              href="/security/kehadiran"
              className="inline-flex items-center gap-2 rounded bg-amber-400 px-3 py-1.5 text-sm font-semibold text-amber-950 shadow-sm hover:bg-amber-300 transition"
            >
              Kehadiran &amp; Patroli Security
              <span aria-hidden="true">→</span>
            </a>
          )}
          {isPengurus && (
            <form action={generateNextMonth}>
              <SubmitButton
                pendingText="Membuat..."
                className="text-sm rounded border border-gray-300 px-3 py-1.5 hover:bg-gray-50 transition"
              >
                Generate Bulan Berikutnya
              </SubmitButton>
            </form>
          )}
          <form className="flex gap-2 items-center text-sm" action="/security">
            {view === "patroli" && <input type="hidden" name="view" value="patroli" />}
            <select
              name="month"
              defaultValue={month}
              className="rounded border border-gray-300 px-2 py-1"
            >
              {MONTH_NAMES.map((m, i) =>
                i + 1 < FIRST_MONTH ? null : (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                )
              )}
            </select>
            <span className="rounded border border-gray-200 bg-gray-50 px-2 py-1 text-gray-500 w-20 text-center">
              {YEAR}
            </span>
            <button
              type="submit"
              className="rounded border border-gray-300 px-3 py-1 hover:bg-gray-50"
            >
              Lihat
            </button>
          </form>
        </div>
      </div>

      {error && (
        <div className="mb-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">
          {error}
        </div>
      )}

      {canAlert && (
        <div className="mb-8 grid gap-4 lg:grid-cols-2">
          <div className="bg-white border border-red-200 rounded-lg p-4">
            <h2 className="text-sm font-semibold text-red-700 mb-1">
              Kirim Alert ke Sekuriti
            </h2>
            <p className="text-xs text-gray-400 mb-3">
              Muncul di aplikasi Security Kiwari di HP petugas. Untuk keadaan
              darurat, tetap telepon langsung (Kontak Security di bawah).
            </p>
            <AlertForm />
          </div>
          <div className="bg-white border border-gray-200 rounded-lg p-4">
            <h2 className="text-sm font-medium text-gray-700 mb-3">Alert Terakhir</h2>
            {(alerts ?? []).length === 0 ? (
              <p className="text-sm text-gray-400">Belum ada alert.</p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {alerts!.map((a) => (
                  <li key={a.id} className="py-2 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-gray-900 whitespace-pre-wrap break-words">{a.message}</p>
                      <span
                        className={`shrink-0 text-[10px] font-medium rounded px-1.5 py-0.5 ${
                          a.status === "open"
                            ? "bg-red-50 text-red-700"
                            : a.status === "acknowledged"
                              ? "bg-amber-50 text-amber-700"
                              : "bg-gray-100 text-gray-500"
                        }`}
                      >
                        {a.status === "open"
                          ? "Belum ditangani"
                          : a.status === "acknowledged"
                            ? "Ditangani"
                            : "Selesai"}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400">
                      <span>
                        {new Date(a.created_at).toLocaleString("id-ID", {
                          dateStyle: "short",
                          timeStyle: "short",
                          timeZone: "Asia/Jakarta",
                        })}
                        {a.households && ` · ${a.households.unit_no}`}
                      </span>
                      {a.security_guards && a.acknowledged_at && (
                        <span>
                          Diterima {a.security_guards.name}{" "}
                          {new Date(a.acknowledged_at).toLocaleTimeString("id-ID", {
                            timeStyle: "short",
                            timeZone: "Asia/Jakarta",
                          })}
                        </span>
                      )}
                      {a.photo_path && (
                        <a
                          href={buktiHref("alert", a.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-600 hover:underline"
                        >
                          Lihat Foto
                        </a>
                      )}
                      {a.status !== "resolved" && (
                        <form action={resolveSecurityAlert}>
                          <input type="hidden" name="id" value={a.id} />
                          <SubmitButton
                            pendingText="..."
                            className="text-blue-600 hover:underline"
                          >
                            Tandai Selesai
                          </SubmitButton>
                        </form>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {canKehadiran && (
        <div className="mb-2 inline-flex rounded-md border border-gray-200 bg-white p-0.5 text-xs font-medium">
          {(["absen", "patroli"] as const).map((v) => (
            <a
              key={v}
              href={`/security?month=${month}${v === "patroli" ? "&view=patroli" : ""}`}
              aria-current={view === v ? "page" : undefined}
              className={`rounded px-3 py-1 transition ${
                view === v ? "bg-gray-900 text-white" : "text-gray-600 hover:bg-gray-50"
              }`}
            >
              {v === "absen" ? "Absen" : "Patroli"}
            </a>
          ))}
        </div>
      )}

      <ScrollRight className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-gray-50 text-gray-500 text-left">
            <tr>
              <th className="px-3 py-2 font-medium sticky left-0 bg-gray-50 whitespace-nowrap">
                Nama
              </th>
              {days.map((d) => (
                <th
                  key={d.dateStr}
                  className={`px-2 py-2 font-medium text-center whitespace-nowrap ${
                    d.isToday
                      ? "bg-blue-50 text-blue-700"
                      : d.isPast
                        ? "bg-gray-100 text-gray-400"
                        : ""
                  }`}
                >
                  {d.dayName}
                  <div className="text-gray-400 font-normal">
                    {d.date.getDate()}
                  </div>
                </th>
              ))}
              <th className="px-2 py-2 font-medium text-center whitespace-nowrap">
                Pagi
              </th>
              <th className="px-2 py-2 font-medium text-center whitespace-nowrap">
                Malam
              </th>
              <th className="px-2 py-2 font-medium text-center whitespace-nowrap">
                OFF
              </th>
              <th className="px-2 py-2 font-medium text-center whitespace-nowrap">
                Jam
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map(({ guard, cells, totals, totalJam }) => (
              <tr key={guard.id}>
                <td className="px-3 py-2 whitespace-nowrap sticky left-0 bg-white font-medium text-gray-900">
                  {guard.name}
                </td>
                {cells.map((c, i) =>
                  view === "patroli" ? (
                    <td
                      key={i}
                      title={
                        c.patrols
                          ? `Patroli ${[1, 2, 3].filter((n) => c.patrols!.has(n)).length}/3`
                          : undefined
                      }
                      className={`px-1.5 py-1.5 text-center whitespace-nowrap ${
                        c.isToday ? "bg-blue-50 ring-1 ring-inset ring-blue-300" : c.isPast ? "bg-gray-50" : ""
                      }`}
                    >
                      <span
                        className={`inline-flex w-[4.75rem] items-center justify-center gap-1 rounded px-1.5 py-0.5 ${
                          c.type ? SHIFT_BADGE[c.type] : "text-gray-200"
                        }`}
                      >
                        <ShiftMark type={c.type} />
                        {c.patrols && (
                          <span className="ml-0.5 inline-flex gap-0.5" aria-hidden="true">
                            {[1, 2, 3].map((n) => (
                              <span
                                key={n}
                                className={`h-2.5 w-2.5 rounded-[2px] ${
                                  c.patrols!.has(n)
                                    ? PATROL_STYLE.done.cell
                                    : c.isPast && !c.isToday && c.date >= ABSEN_TRACKING_START
                                      ? PATROL_STYLE.missed.cell
                                      : PATROL_STYLE.pending.cell
                                }`}
                              />
                            ))}
                          </span>
                        )}
                      </span>
                    </td>
                  ) : (
                  <td
                    key={i}
                    title={
                      c.absen === "swap" && c.replacedBy
                        ? `Digantikan ${c.replacedBy} (tukar shift)`
                        : c.absen
                          ? ABSEN_STYLE[c.absen].title
                          : undefined
                    }
                    className={`px-1.5 py-1.5 text-center whitespace-nowrap ${
                      c.absen
                        ? ABSEN_STYLE[c.absen].cell
                        : c.isToday
                          ? "bg-blue-50"
                          : c.isPast
                            ? "bg-gray-50"
                            : ""
                    } ${c.isToday ? "ring-1 ring-inset ring-blue-300" : ""}`}
                  >
                    <span
                      title={c.auto ? "Digenerate otomatis dari pola rotasi" : undefined}
                      className={`inline-block text-center rounded px-1.5 py-0.5 ${
                        canKehadiran ? "w-[4.75rem]" : "w-14"
                      } ${
                        c.type ? SHIFT_BADGE[c.type] : "text-gray-200"
                      } ${c.auto ? "ring-1 ring-dashed ring-gray-300" : ""}`}
                    >
                      <ShiftMark type={c.type} />
                      {c.auto && "*"}
                      {c.absen && (
                        <span
                          aria-label={ABSEN_STYLE[c.absen].title}
                          className={`ml-1 inline-block rounded-sm px-1 align-[1px] text-[9px] font-bold leading-[12px] ${ABSEN_STYLE[c.absen].cell} ${ABSEN_STYLE[c.absen].text}`}
                        >
                          {ABSEN_STYLE[c.absen].mark}
                        </span>
                      )}
                    </span>
                  </td>
                  )
                )}
                <td className="px-2 py-2 text-center text-gray-500">
                  {totals.pagi}
                </td>
                <td className="px-2 py-2 text-center text-gray-500">
                  {totals.malam}
                </td>
                <td className="px-2 py-2 text-center text-gray-500">
                  {totals.off}
                </td>
                <td className="px-2 py-2 text-center text-gray-500 whitespace-nowrap">
                  {totalJam} Jam
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={days.length + 5}
                  className="px-3 py-6 text-center text-gray-400"
                >
                  Belum ada data jadwal.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ScrollRight>
      {view === "patroli" && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500 mt-2">
          {(["done", "missed", "pending"] as const).map((k) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span className={`h-2.5 w-2.5 rounded-[2px] ${PATROL_STYLE[k].cell}`} />
              {PATROL_STYLE[k].title}
            </span>
          ))}
          <span>Kotak 1–3 = Patroli 1, 2, 3 di shift itu</span>
        </div>
      )}
      {view === "absen" && canKehadiran && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500 mt-2">
          {(["both", "masuk", "pulang", "swap", "none"] as const).map((k) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span
                className={`inline-flex h-4 min-w-6 items-center justify-center rounded px-1 text-[10px] font-bold ${ABSEN_STYLE[k].cell} ${ABSEN_STYLE[k].text}`}
              >
                {ABSEN_STYLE[k].mark}
              </span>
              {ABSEN_STYLE[k].title}
            </span>
          ))}
        </div>
      )}
      {rows.some((r) => r.cells.some((c) => c.auto)) && (
        <p className="text-xs text-gray-400 mt-2">
          * Digenerate otomatis dari pola rotasi — belum tentu final, cek
          ulang sebelum dipakai.
        </p>
      )}

      {contacts.length > 0 && (
        <div className="mt-8">
          <h2 className="text-sm font-medium text-gray-700 mb-3">
            Kontak Security
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {contacts.map(({ guard, todayShift }) => (
              <div
                key={guard.id}
                className="bg-white border border-gray-200 rounded-lg px-4 py-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-gray-900 text-sm">
                    {guard.name}
                  </span>
                  {todayShift && (
                    <span
                      title="Shift hari ini"
                      className={`text-[10px] font-medium rounded px-1.5 py-0.5 ${
                        todayShift === "off"
                          ? "bg-gray-100 text-gray-500"
                          : SHIFT_BADGE[todayShift]
                      }`}
                    >
                      {todayShift === "off"
                        ? "Libur hari ini"
                        : `${SHIFT_LABELS[todayShift]} hari ini`}
                    </span>
                  )}
                </div>
                <a
                  href={`tel:${guard.phone}`}
                  className="block text-sm text-gray-600 hover:text-blue-600 mt-1 tabular-nums"
                >
                  {guard.phone}
                </a>
                <a
                  href={buildWaMeUrl(guard.phone!, "")}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-block text-xs text-green-700 hover:underline mt-1"
                >
                  Chat WhatsApp
                </a>
              </div>
            ))}
          </div>
        </div>
      )}

      {canKehadiran && (
      <div className="mt-8">
        <h2 className="text-sm font-medium text-gray-700 mb-1">
          Ringkasan Kehadiran &amp; Patroli {periodLabel}
        </h2>
        <p className="text-xs text-gray-400 mb-3">
          Bahan pertimbangan bonus/insentif — bukan perhitungan otomatis.
          Detail per absen ada di{" "}
          <a href="/security/kehadiran" className="text-blue-600 hover:underline">
            Kehadiran &amp; Patroli
          </a>
          .
        </p>
        <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-500 text-left">
              <tr>
                <th className="px-3 py-2 font-medium">Nama</th>
                <th className="px-3 py-2 font-medium text-center">
                  Shift Terjadwal
                </th>
                <th className="px-3 py-2 font-medium text-center">
                  Absen Masuk
                </th>
                <th className="px-3 py-2 font-medium text-center">Ditolak</th>
                <th className="px-3 py-2 font-medium text-center">
                  Tingkat Kehadiran
                </th>
                <th className="px-3 py-2 font-medium text-center">
                  Absen Pulang
                </th>
                <th className="px-3 py-2 font-medium text-center">
                  Laporan Patroli
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {summaryRows.map((s) => (
                <tr key={s.guard.id}>
                  <td className="px-3 py-2 font-medium text-gray-900 whitespace-nowrap">
                    {s.guard.name}
                  </td>
                  <td className="px-3 py-2 text-center text-gray-500">
                    {s.scheduledShifts}
                  </td>
                  <td className="px-3 py-2 text-center text-emerald-700">
                    {s.confirmed}
                  </td>
                  <td className="px-3 py-2 text-center text-red-600">
                    {s.rejected}
                  </td>
                  <td className="px-3 py-2 text-center">
                    {s.attendanceRate === null ? (
                      <span className="text-gray-300">—</span>
                    ) : (
                      <span
                        className={
                          s.attendanceRate >= 90
                            ? "text-emerald-700 font-medium"
                            : s.attendanceRate >= 70
                              ? "text-amber-600 font-medium"
                              : "text-red-600 font-medium"
                        }
                      >
                        {s.attendanceRate}%
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-center text-gray-500">
                    {s.pulangCount}
                  </td>
                  <td className="px-3 py-2 text-center text-gray-500">
                    {s.patrolCount}
                  </td>
                </tr>
              ))}
              {summaryRows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-gray-400">
                    Belum ada data.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}
    </div>
  );
}

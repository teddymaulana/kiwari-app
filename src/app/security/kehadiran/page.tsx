import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { buktiHref } from "@/lib/bukti";
import { getCurrentUser, SECURITY_KEHADIRAN_ACCESS } from "@/lib/auth";
import { setGuardPin, rejectCheckin } from "./actions";
import RejectCheckinForm from "./RejectCheckinForm";
import GuardPinForm from "./GuardPinForm";
import PhotoArchive from "./PhotoArchive";
import type { SecurityGuard, SecurityCheckin, SecurityPatrol } from "@/lib/types";
import { SHIFT_LABELS, CHECKIN_STATUS_LABELS } from "@/lib/types";

// Always Jakarta time — the server (Vercel) runs in UTC.
const TZ = "Asia/Jakarta";
function dateTime(iso: string) {
  return new Date(iso).toLocaleString("id-ID", { timeZone: TZ });
}
function clock(iso: string) {
  return new Date(iso).toLocaleTimeString("id-ID", {
    timeZone: TZ,
    hour: "2-digit",
    minute: "2-digit",
  });
}

// When a submission carries captured_at (sent from the Android app, which
// may queue it offline — see schema.sql), show when the photo was taken
// alongside when it actually arrived, so a late send is visible.
function sentTimes(sentAt: string, capturedAt: string | null, label: string) {
  const sent = dateTime(sentAt);
  if (!capturedAt) return `${label} ${sent}`;
  return `Foto ${dateTime(capturedAt)} · Dikirim ${sent}`;
}

// When the guard actually did it: the phone's photo/report time, else
// arrival at the server.
const checkinAt = (c: SecurityCheckin) => c.captured_at ?? c.checked_in_at;
const patrolAt = (p: SecurityPatrol) => p.captured_at ?? p.submitted_at;

// Default date range of the filter (Rekap, Riwayat, Laporan Patroli).
const DEFAULT_DAYS = 14;

// YYYY-MM-DD in Jakarta, n days ago — compared against shift_date.
function jakartaDate(daysBack = 0) {
  return new Date(Date.now() - daysBack * 24 * 60 * 60 * 1000).toLocaleDateString("en-CA", {
    timeZone: TZ,
  });
}
const isDate = (v: string | undefined): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

// Small photo thumbnail for Rekap per Shift: opens the full-size photo;
// photos removed by Arsip Foto (no signed URL) show as "arsip".
function Thumb({ href, src, alt }: { href: string; src: string | undefined; alt: string }) {
  if (!src) {
    return (
      <span
        title="Foto sudah diarsipkan (lihat ZIP Arsip Foto)"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded border border-dashed border-gray-300 bg-gray-50 text-[9px] text-gray-400"
      >
        arsip
      </span>
    );
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title="Buka ukuran penuh" className="block shrink-0">
      {/* eslint-disable-next-line @next/next/no-img-element -- signed storage URL */}
      <img
        src={src}
        alt={alt}
        loading="lazy"
        className="h-10 w-10 rounded border border-gray-200 object-cover hover:opacity-80"
      />
    </a>
  );
}

export default async function SecurityKehadiranPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; guard?: string; from?: string; to?: string }>;
}) {
  const user = await getCurrentUser();
  if (user?.role !== "pengurus") redirect("/report");
  if (!SECURITY_KEHADIRAN_ACCESS.includes(user.email)) redirect("/security");

  const sp = await searchParams;
  const { error } = sp;
  // Filter: personel + tanggal (shift date), for Rekap per Shift, Riwayat
  // Kehadiran and Laporan Patroli.
  const filterGuard = sp.guard || "";
  const filterFrom = isDate(sp.from) ? sp.from : jakartaDate(DEFAULT_DAYS);
  const filterTo = isDate(sp.to) ? sp.to : jakartaDate();
  // Quick ranges (keep the chosen personel). Minggu ini = Senin–hari ini.
  const today = jakartaDate();
  const yesterday = jakartaDate(1);
  // Arsip Foto defaults to last month (the one usually ready to archive).
  const [ty, tm] = today.split("-").map(Number);
  const lastMonth = tm === 1 ? `${ty - 1}-12` : `${ty}-${String(tm - 1).padStart(2, "0")}`;
  const sinceMonday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const quickRanges = [
    { label: "Hari ini", from: today, to: today },
    { label: "Kemarin", from: yesterday, to: yesterday },
    { label: "Minggu ini", from: jakartaDate(sinceMonday), to: today },
  ];
  const rangeHref = (from: string, to: string) =>
    `/security/kehadiran?${new URLSearchParams({
      ...(filterGuard ? { guard: filterGuard } : {}),
      from,
      to,
    })}`;
  const inFilter = (r: { guard_id: string; shift_date: string }) =>
    (!filterGuard || r.guard_id === filterGuard) &&
    r.shift_date >= filterFrom &&
    r.shift_date <= filterTo;

  const supabase = await createClient();
  const [
    { data: guards },
    { data: checkins },
    { data: patrols },
    { data: shifts },
    { data: patrolPhotos },
  ] = await Promise.all([
    // All guards, so former guards' old records still show a name; only
    // active ones get PINs and appear in the filter.
    supabase
      .from("security_guards")
      .select("*")
      .order("name")
      .returns<SecurityGuard[]>(),
    supabase
      .from("security_checkins")
      .select("*")
      .order("checked_in_at", { ascending: false })
      .returns<SecurityCheckin[]>(),
    supabase
      .from("security_patrols")
      .select("*")
      .order("submitted_at", { ascending: false })
      .returns<SecurityPatrol[]>(),
    // Schedule for the filter range, to flag absen/patroli done outside a
    // guard's scheduled shift (e.g. swapped with a colleague).
    supabase
      .from("security_shifts")
      .select("guard_id, shift_date, shift_type")
      .gte("shift_date", filterFrom)
      .lte("shift_date", filterTo)
      .in("shift_type", ["pagi", "malam"])
      .returns<{ guard_id: string; shift_date: string; shift_type: string }[]>(),
    // Laporan Patroli photos 2–5 (photo 1 is security_patrols.photo_path).
    supabase
      .from("security_patrol_photos")
      .select("id, patrol_id, position, photo_path")
      .returns<{ id: string; patrol_id: string; position: number; photo_path: string }[]>(),
  ]);

  // Patrol id → its photos in order (photo 1, then 2–5): the full-size
  // link (signed on click, never expires) and the storage path, signed
  // below for the thumbnail.
  const patrolPhotoLinks = new Map<string, { href: string; path: string }[]>();
  (patrols ?? []).forEach((p) => {
    if (p.photo_path) {
      patrolPhotoLinks.set(p.id, [{ href: buktiHref("patrol", p.id), path: p.photo_path }]);
    }
  });
  (patrolPhotos ?? [])
    .slice()
    .sort((a, b) => a.position - b.position)
    .forEach((ph) => {
      const list = patrolPhotoLinks.get(ph.patrol_id) ?? [];
      list.push({ href: buktiHref("patrol-photo", ph.id), path: ph.photo_path });
      patrolPhotoLinks.set(ph.patrol_id, list);
    });

  const guardMap = new Map((guards ?? []).map((g) => [g.id, g.name]));
  const activeGuards = (guards ?? []).filter((g) => g.is_active);
  const noPatrol = new Set((guards ?? []).filter((g) => g.needs_patrol === false).map((g) => g.id));
  // Absen-masuk-only guards (Rahmat): no absen pulang, no patrols.
  const masukOnly = new Set((guards ?? []).filter((g) => g.masuk_only).map((g) => g.id));
  const scheduled = new Set(
    (shifts ?? []).map((sh) => `${sh.guard_id}|${sh.shift_date}|${sh.shift_type}`)
  );

  const photoUrls = new Map<string, string>();
  (checkins ?? [])
    .filter((c) => c.photo_path)
    .forEach((c) => photoUrls.set(`checkin-${c.id}`, buktiHref("checkin", c.id)));
  (patrols ?? [])
    .filter((p) => p.photo_path)
    .forEach((p) => photoUrls.set(`patrol-${p.id}`, buktiHref("patrol", p.id)));

  // Absen count as soon as they arrive (no confirmation step); pengurus can
  // still Tolak a wrong one from Riwayat Kehadiran.
  const history = (checkins ?? []).filter(inFilter);
  const filteredPatrols = (patrols ?? []).filter(inFilter);

  // Thumbnails for the patrols shown: one batch of signed URLs (an hour is
  // plenty for viewing the page). Photos already removed by Arsip Foto
  // get no URL and show as "diarsipkan".
  const thumbUrl = new Map<string, string>();
  // Absen photos (masuk/pulang) too, for Rekap per Shift.
  const thumbPaths = [
    ...filteredPatrols.flatMap((p) => (patrolPhotoLinks.get(p.id) ?? []).map((ph) => ph.path)),
    ...history.flatMap((c) => (c.photo_path ? [c.photo_path] : [])),
  ];
  if (thumbPaths.length > 0) {
    const { data: signed } = await createAdminClient()
      .storage.from("bukti-kehadiran")
      .createSignedUrls(thumbPaths, 60 * 60);
    (signed ?? []).forEach((sgn, i) => {
      if (sgn.signedUrl && !sgn.error) thumbUrl.set(thumbPaths[i], sgn.signedUrl);
    });
  }

  // Rekap per Shift: one row per guard per shift with any activity in the
  // filter — absen masuk, absen pulang and every patrol time.
  type Recap = {
    guard_id: string;
    shift_date: string;
    shift_type: "pagi" | "malam";
    masuk?: SecurityCheckin;
    pulang?: SecurityCheckin;
    patrols: SecurityPatrol[];
  };
  const recapMap = new Map<string, Recap>();
  const recapRow = (r: { guard_id: string; shift_date: string; shift_type: "pagi" | "malam" }) => {
    const key = `${r.guard_id}|${r.shift_date}|${r.shift_type}`;
    let row = recapMap.get(key);
    if (!row) {
      row = { guard_id: r.guard_id, shift_date: r.shift_date, shift_type: r.shift_type, patrols: [] };
      recapMap.set(key, row);
    }
    return row;
  };
  (checkins ?? [])
    .filter(inFilter)
    .forEach((c) => {
      recapRow(c)[c.checkin_type === "pulang" ? "pulang" : "masuk"] = c;
    });
  filteredPatrols
    .forEach((p) => recapRow(p).patrols.push(p));
  // Tukar shift: the colleague this shift was covering, if the guard said so.
  const replacedOf = (r: Recap) =>
    r.masuk?.replaces_guard_id ??
    r.pulang?.replaces_guard_id ??
    r.patrols.find((p) => p.replaces_guard_id)?.replaces_guard_id ??
    null;
  const recap = [...recapMap.values()].sort(
    (a, b) =>
      b.shift_date.localeCompare(a.shift_date) ||
      (a.shift_type === b.shift_type ? 0 : a.shift_type === "malam" ? -1 : 1) ||
      (guardMap.get(a.guard_id) ?? "").localeCompare(guardMap.get(b.guard_id) ?? "")
  );
  recap.forEach((r) => r.patrols.sort((a, b) => patrolAt(a).localeCompare(patrolAt(b))));

  return (
    <div className="max-w-4xl mx-auto px-4 py-8 space-y-8">
      <div>
        <h1 className="text-lg font-semibold text-gray-900 mb-1">
          Kehadiran &amp; Patroli Security
        </h1>
        <p className="text-sm text-gray-500">
          Petugas absen dan lapor patroli lewat aplikasi Security Kiwari di
          HP. Setiap orang butuh PIN di bawah untuk bisa masuk.
        </p>
      </div>

      {error && (
        <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">
          {error}
        </div>
      )}

      <div>
        <h2 className="text-sm font-medium text-gray-700 mb-2">PIN Security</h2>
        <div className="bg-white border border-gray-200 rounded-lg divide-y divide-gray-100">
          {activeGuards.map((g) => (
            <div
              key={g.id}
              className="px-4 py-2.5 flex items-center justify-between gap-3"
            >
              <span className="text-sm text-gray-900">{g.name}</span>
              <GuardPinForm
                action={setGuardPin.bind(null, g.id)}
                hasPin={!!g.pin}
              />
            </div>
          ))}
          {activeGuards.length === 0 && (
            <div className="px-4 py-6 text-center text-gray-400 text-sm">
              Belum ada data security.
            </div>
          )}
        </div>
      </div>

      <form
        action="/api/security/export"
        className="bg-white border border-gray-200 rounded-lg p-3 flex flex-wrap items-end gap-3 text-sm"
      >
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">Rekap Absensi &amp; Patroli per bulan</span>
          <input
            type="month"
            name="month"
            defaultValue={jakartaDate().slice(0, 7)}
            className="rounded border border-gray-300 px-2 py-1"
          />
        </label>
        <button
          type="submit"
          className="rounded bg-emerald-600 text-white px-4 py-1.5 font-medium hover:bg-emerald-700"
        >
          Download Excel
        </button>
        <p className="w-full text-xs text-gray-400">
          File .xlsx berwarna (bisa dibuka di Excel / Google Sheets): rekap per hari, detail
          per shift, dan laporan patroli.
        </p>
      </form>

      <PhotoArchive currentMonth={today.slice(0, 7)} lastMonth={lastMonth} />

      <form
        action="/security/kehadiran"
        className="bg-white border border-gray-200 rounded-lg p-3 flex flex-wrap items-end gap-3 text-sm"
      >
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">Personel</span>
          <select
            name="guard"
            defaultValue={filterGuard}
            className="rounded border border-gray-300 px-2 py-1.5"
          >
            <option value="">Semua</option>
            {activeGuards.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">Dari tanggal</span>
          <input
            type="date"
            name="from"
            defaultValue={filterFrom}
            className="rounded border border-gray-300 px-2 py-1"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">Sampai tanggal</span>
          <input
            type="date"
            name="to"
            defaultValue={filterTo}
            className="rounded border border-gray-300 px-2 py-1"
          />
        </label>
        <button
          type="submit"
          className="rounded bg-gray-900 text-white px-4 py-1.5 font-medium hover:bg-gray-700"
        >
          Tampilkan
        </button>
        <a href="/security/kehadiran" className="text-blue-600 hover:underline py-1.5">
          Reset
        </a>
        <div className="w-full flex flex-wrap gap-2">
          {quickRanges.map((r) => {
            const active = r.from === filterFrom && r.to === filterTo;
            return (
              <a
                key={r.label}
                href={rangeHref(r.from, r.to)}
                className={`rounded-full border px-3 py-1 text-xs font-medium ${
                  active
                    ? "border-gray-900 bg-gray-900 text-white"
                    : "border-gray-300 text-gray-700 hover:bg-gray-50"
                }`}
              >
                {r.label}
              </a>
            );
          })}
        </div>
        <p className="w-full text-xs text-gray-400">
          Berlaku untuk Rekap per Shift, Riwayat Kehadiran dan Laporan Patroli di bawah.
        </p>
      </form>

      <div>
        <h2 className="text-sm font-medium text-gray-700 mb-1">
          Rekap per Shift
        </h2>
        <p className="text-xs text-gray-400 mb-2">
          Jam = saat foto diambil / laporan ditulis di HP petugas.
        </p>
        <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-500 text-left">
              <tr>
                <th className="px-3 py-2 font-medium">Tanggal</th>
                <th className="px-3 py-2 font-medium">Shift</th>
                <th className="px-3 py-2 font-medium">Nama</th>
                <th className="px-3 py-2 font-medium">Masuk</th>
                <th className="px-3 py-2 font-medium">Pulang</th>
                <th className="px-3 py-2 font-medium">Patroli</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {recap.map((r) => (
                <tr key={`${r.guard_id}-${r.shift_date}-${r.shift_type}`} className="align-top">
                  <td className="px-3 py-2 whitespace-nowrap">
                    {new Date(r.shift_date).toLocaleDateString("id-ID")}
                  </td>
                  <td className="px-3 py-2 text-gray-500 whitespace-nowrap">
                    {SHIFT_LABELS[r.shift_type]}
                    {replacedOf(r) ? (
                      <div className="text-[11px] text-violet-700">
                        menggantikan {guardMap.get(replacedOf(r)!) ?? "rekan"}
                      </div>
                    ) : !scheduled.has(`${r.guard_id}|${r.shift_date}|${r.shift_type}`) && (
                      <div
                        title="Tidak ada di jadwal petugas ini (misalnya tukar shift)"
                        className="text-[11px] text-orange-600"
                      >
                        di luar jadwal
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {guardMap.get(r.guard_id) ?? r.guard_id}
                  </td>
                  {[r.masuk, r.pulang].map((c, i) => (
                    <td key={i} className="px-3 py-2 whitespace-nowrap">
                      {c ? (
                        <>
                          <div className="flex items-start gap-2">
                            {c.photo_path && (
                              <Thumb
                                href={buktiHref("checkin", c.id)}
                                src={thumbUrl.get(c.photo_path)}
                                alt={`Foto absen ${i === 1 ? "pulang" : "masuk"} ${guardMap.get(r.guard_id) ?? ""}`}
                              />
                            )}
                            <span className="tabular-nums">{clock(checkinAt(c))}</span>
                          </div>
                          {i === 1 && c.report && (
                            <div
                              title={c.report}
                              className="mt-0.5 max-w-56 whitespace-normal text-xs text-gray-500 line-clamp-2"
                            >
                              {c.report}
                            </div>
                          )}
                          {c.status !== "confirmed" && (
                            <span
                              className={`ml-1 text-xs ${
                                c.status === "rejected" ? "text-red-600" : "text-amber-600"
                              }`}
                            >
                              ({CHECKIN_STATUS_LABELS[c.status]})
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-gray-300">
                          {i === 1 && masukOnly.has(r.guard_id) ? "tidak perlu" : "—"}
                        </span>
                      )}
                    </td>
                  ))}
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.patrols.length === 0 ? (
                      <span className="text-gray-300">
                        {noPatrol.has(r.guard_id) ? "tidak perlu" : "—"}
                      </span>
                    ) : (
                      <div className="flex flex-wrap gap-2 text-gray-700 tabular-nums">
                        {r.patrols.map((p) => {
                          const photos = patrolPhotoLinks.get(p.id) ?? [];
                          return (
                            <div key={p.id} className="flex flex-col items-center gap-0.5 text-xs">
                              {photos[0] ? (
                                <span className="relative">
                                  <Thumb
                                    href={photos[0].href}
                                    src={thumbUrl.get(photos[0].path)}
                                    alt={`Foto patroli ${p.patrol_no} ${guardMap.get(r.guard_id) ?? ""}`}
                                  />
                                  {photos.length > 1 && (
                                    <span
                                      title={`${photos.length} foto — semua ada di Laporan Patroli`}
                                      className="absolute -right-1 -top-1 rounded-full bg-gray-900 px-1 text-[9px] font-semibold leading-[14px] text-white"
                                    >
                                      {photos.length}
                                    </span>
                                  )}
                                </span>
                              ) : (
                                <span className="h-10 w-10 rounded border border-dashed border-gray-200" />
                              )}
                              <span>
                                <span className="text-gray-400">P{p.patrol_no}</span> {clock(patrolAt(p))}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {recap.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-gray-400">
                    Belum ada absen atau patroli.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h2 className="text-sm font-medium text-gray-700 mb-2">Riwayat Kehadiran</h2>
        <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-500 text-left">
              <tr>
                <th className="px-3 py-2 font-medium">Tanggal</th>
                <th className="px-3 py-2 font-medium">Nama</th>
                <th className="px-3 py-2 font-medium">Shift</th>
                <th className="px-3 py-2 font-medium">Jenis</th>
                <th className="px-3 py-2 font-medium">Absen</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Foto</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {history.map((c) => (
                <tr key={c.id}>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {new Date(c.shift_date).toLocaleDateString("id-ID")}
                  </td>
                  <td className="px-3 py-2">{guardMap.get(c.guard_id) ?? c.guard_id}</td>
                  <td className="px-3 py-2 text-gray-500">{SHIFT_LABELS[c.shift_type]}</td>
                  <td className="px-3 py-2 text-gray-500 whitespace-nowrap">
                    {c.checkin_type === "pulang" ? "Pulang" : "Masuk"}
                  </td>
                  <td className="px-3 py-2 text-gray-500 whitespace-nowrap">
                    {dateTime(c.checked_in_at)}
                    {c.captured_at && (
                      <div className="text-xs text-gray-400">
                        Foto {dateTime(c.captured_at)}
                      </div>
                    )}
                    {c.report && (
                      <div className="mt-1 max-w-xs whitespace-pre-wrap text-xs text-gray-700">
                        <span className="text-gray-400">Laporan: </span>
                        {c.report}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {c.status === "rejected" ? (
                      <span className="text-xs rounded-full px-2 py-0.5 bg-red-50 text-red-700">
                        {CHECKIN_STATUS_LABELS[c.status]}
                      </span>
                    ) : (
                      <RejectCheckinForm
                        action={rejectCheckin.bind(null, c.id)}
                        guardName={guardMap.get(c.guard_id) ?? "security"}
                        shiftLabel={`${c.checkin_type === "pulang" ? "pulang" : "masuk"} ${SHIFT_LABELS[c.shift_type]}, ${new Date(c.shift_date).toLocaleDateString("id-ID")}`}
                      />
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <a
                      href={photoUrls.get(`checkin-${c.id}`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-blue-600 hover:text-blue-700"
                    >
                      Lihat
                    </a>
                  </td>
                </tr>
              ))}
              {history.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-gray-400">
                    Belum ada riwayat.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h2 className="text-sm font-medium text-gray-700 mb-2">Laporan Patroli</h2>
        <div className="bg-white border border-gray-200 rounded-lg divide-y divide-gray-100">
          {filteredPatrols.map((p) => (
            <div key={p.id} className="px-4 py-3">
              <div className="text-sm">
                <span className="font-medium text-gray-900">
                  {guardMap.get(p.guard_id) ?? p.guard_id}
                </span>{" "}
                <span className="text-gray-500">
                  — Patroli {p.patrol_no}, {SHIFT_LABELS[p.shift_type]},{" "}
                  {new Date(p.shift_date).toLocaleDateString("id-ID")}
                </span>
              </div>
              <p className="text-sm text-gray-700 mt-1 whitespace-pre-wrap">{p.report}</p>
              <div className="text-xs text-gray-400 mt-1">
                {sentTimes(p.submitted_at, p.captured_at, "Dikirim")}
              </div>
              {(patrolPhotoLinks.get(p.id) ?? []).length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {(patrolPhotoLinks.get(p.id) ?? []).map((ph, i) => {
                    const src = thumbUrl.get(ph.path);
                    return src ? (
                      <a
                        key={ph.href}
                        href={ph.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`Foto ${i + 1} — buka ukuran penuh`}
                        className="block"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element -- signed storage URL */}
                        <img
                          src={src}
                          alt={`Foto ${i + 1} patroli ${guardMap.get(p.guard_id) ?? ""}`}
                          loading="lazy"
                          className="h-16 w-16 rounded border border-gray-200 object-cover hover:opacity-80"
                        />
                      </a>
                    ) : (
                      <span
                        key={ph.href}
                        title="Foto sudah diarsipkan (lihat ZIP Arsip Foto)"
                        className="flex h-16 w-16 items-center justify-center rounded border border-dashed border-gray-300 bg-gray-50 text-[10px] text-gray-400"
                      >
                        diarsipkan
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
          {filteredPatrols.length === 0 && (
            <div className="px-4 py-6 text-center text-gray-400 text-sm">
              Belum ada laporan patroli.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

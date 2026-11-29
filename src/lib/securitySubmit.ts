import { createAdminClient } from "@/lib/supabase/admin";
import { stampPhoto, stampTime } from "@/lib/photoStamp";

// Write path for a guard's Absen Kehadiran and Laporan Patroli, used by
// the Android app's JSON API (api/security/checkin, api/security/patroli).
// Returns an Indonesian error message for the caller to send back as JSON.

type ShiftType = "pagi" | "malam";
// duplicate: the unique (guard, shift) row already exists — for the app's
// offline queue that usually means an earlier send got through but its
// response was lost, so it can treat the item as delivered.
// resend: the duplicate is this same report arriving again (same client_id),
// as opposed to a different report for a slot that's already taken.
type Result =
  | { error: string; duplicate?: boolean; resend?: boolean }
  | { error?: undefined; duplicate?: undefined; resend?: undefined };

// Phone-clock time the photo was taken / report written (see the
// captured_at comment in schema.sql). Optional and best-effort: anything
// unparseable is just dropped rather than failing the submission.
function parseCapturedAt(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

type CheckinType = "masuk" | "pulang";

// Older app builds don't send checkin_type — their absen is the masuk one.
function parseCheckinType(value: string | undefined): CheckinType | null {
  if (!value) return "masuk";
  return value === "masuk" || value === "pulang" ? value : null;
}

// Laporan Patroli 1, 2, 3 per guard per shift.
export const MAX_PATROLS = 3;

// Tukar shift: the colleague being covered, if any. Must be another
// active guard; anything else is ignored rather than failing the absen.
async function parseReplaces(value: string | undefined, guard_id: string): Promise<string | null> {
  if (!value || value === guard_id || !/^[0-9a-f-]{36}$/i.test(value)) return null;
  const { data } = await createAdminClient()
    .from("security_guards")
    .select("id")
    .eq("id", value)
    .eq("is_active", true)
    .maybeSingle();
  return data ? value : null;
}

// The photo to store: stamped with when it was taken and who/what it's
// for (lib/photoStamp.ts), or the original if stamping fails.
async function stampedUpload(photo: File, capturedAt: string | undefined, label: string) {
  const stamped = await stampPhoto(photo, stampTime(parseCapturedAt(capturedAt)), label);
  return stamped
    ? { body: stamped, contentType: "image/jpeg", ext: "jpg" }
    : { body: photo, contentType: photo.type, ext: photo.name.split(".").pop() || "jpg" };
}

export function isShiftType(value: string): value is ShiftType {
  return value === "pagi" || value === "malam";
}

// No login system for guards — guard_id + plaintext PIN, see the
// security_guards.pin comment in schema.sql.
export async function verifyGuard(
  guard_id: string,
  pin: string
): Promise<{ id: string; name: string; needs_patrol: boolean; masuk_only: boolean } | null> {
  if (!guard_id || !pin) return null;
  const admin = createAdminClient();
  const { data: guard } = await admin
    .from("security_guards")
    .select("id, name, pin, is_active, needs_patrol, masuk_only")
    .eq("id", guard_id)
    .maybeSingle<{
      id: string;
      name: string;
      pin: string | null;
      is_active: boolean;
      needs_patrol: boolean | null;
      masuk_only: boolean | null;
    }>();
  if (!guard || !guard.is_active || !guard.pin || guard.pin !== pin) return null;
  return {
    id: guard.id,
    name: guard.name,
    needs_patrol: guard.needs_patrol !== false && guard.masuk_only !== true,
    masuk_only: guard.masuk_only === true,
  };
}

export async function saveCheckin(input: {
  guard_id: string;
  pin: string;
  shift_date: string;
  shift_type: string;
  photo: File | null;
  captured_at?: string;
  checkin_type?: string;
  replaces_guard_id?: string;
  report?: string;
}): Promise<Result> {
  const { guard_id, pin, shift_date, shift_type, photo } = input;
  const checkin_type = parseCheckinType(input.checkin_type);
  if (!checkin_type) return { error: "Jenis absen tidak valid" };
  // Absen Pulang comes with the guard's end-of-shift report. Older app
  // builds don't send one, so it isn't enforced here (the app requires it).
  const report = checkin_type === "pulang" ? input.report?.trim().slice(0, 2000) || null : null;
  if (!guard_id || !pin) return { error: "Pilih nama dan isi PIN" };
  if (!shift_date || !isShiftType(shift_type)) return { error: "Shift tidak valid" };
  if (!photo || photo.size === 0) return { error: "Foto wajib diisi" };

  const guard = await verifyGuard(guard_id, pin);
  if (!guard) return { error: "Nama atau PIN salah" };
  if (guard.masuk_only && checkin_type === "pulang") {
    return { error: "Petugas ini hanya absen masuk" };
  }

  const admin = createAdminClient();
  const upload = await stampedUpload(
    photo,
    input.captured_at,
    `${guard.name} · Absen ${checkin_type === "pulang" ? "Pulang" : "Masuk"}`
  );
  const path = `checkin/${guard_id}/${Date.now()}-${checkin_type}-${crypto.randomUUID()}.${upload.ext}`;
  const { error: uploadError } = await admin.storage
    .from("bukti-kehadiran")
    .upload(path, upload.body, { contentType: upload.contentType });
  if (uploadError) return { error: "Gagal mengunggah foto: " + uploadError.message };

  const { error } = await admin.from("security_checkins").insert({
    guard_id,
    shift_date,
    shift_type,
    photo_path: path,
    captured_at: parseCapturedAt(input.captured_at),
    checkin_type,
    // Counts straight away — pengurus only step in to Tolak a wrong one.
    status: "confirmed",
    replaces_guard_id: await parseReplaces(input.replaces_guard_id, guard_id),
    report,
  });
  if (error) {
    await admin.storage.from("bukti-kehadiran").remove([path]);
    if (error.code === "23505") {
      return {
        error: `Sudah pernah absen ${checkin_type} untuk shift ini`,
        duplicate: true,
      };
    }
    return { error: error.message };
  }
  return {};
}

export async function savePatrol(input: {
  guard_id: string;
  pin: string;
  shift_date: string;
  shift_type: string;
  report: string;
  photo: File | null;
  captured_at?: string;
  client_id?: string;
  patrol_no?: string;
  replaces_guard_id?: string;
}): Promise<Result> {
  const { guard_id, pin, shift_date, shift_type, report, photo } = input;
  // Up to MAX_PATROLS per guard per shift, each in its own numbered slot
  // (Patroli 1, 2, 3). client_id is the app's queue id: the same id
  // arriving twice is a resend whose first reply was lost.
  const client_id = input.client_id?.slice(0, 100) || null;
  if (!guard_id || !pin) return { error: "Pilih nama dan isi PIN" };
  if (!shift_date || !isShiftType(shift_type)) return { error: "Shift tidak valid" };

  if (!photo || photo.size === 0) return { error: "Foto patroli wajib diisi" };

  const guard = await verifyGuard(guard_id, pin);
  if (!guard) return { error: "Nama atau PIN salah" };
  if (!guard.needs_patrol) return { error: "Petugas ini tidak perlu lapor patroli" };

  const admin = createAdminClient();

  // A resend of a patrol we already have: report it as delivered.
  if (client_id) {
    const { data: same } = await admin
      .from("security_patrols")
      .select("id")
      .eq("client_id", client_id)
      .maybeSingle();
    if (same) return { error: "Laporan patroli ini sudah terkirim", duplicate: true, resend: true };
  }

  // Which slot: the one the app asked for, else (older app builds) the
  // first free one.
  const { data: existing } = await admin
    .from("security_patrols")
    .select("patrol_no")
    .eq("guard_id", guard_id)
    .eq("shift_date", shift_date)
    .eq("shift_type", shift_type)
    .returns<{ patrol_no: number }[]>();
  const taken = new Set((existing ?? []).map((p) => p.patrol_no));
  const asked = Number(input.patrol_no);
  const patrol_no =
    asked >= 1 && asked <= MAX_PATROLS
      ? asked
      : [1, 2, 3].find((n) => !taken.has(n)) ?? null;
  if (!patrol_no) {
    return { error: `Sudah ${MAX_PATROLS} kali lapor patroli untuk shift ini` };
  }
  if (taken.has(patrol_no)) {
    return { error: `Patroli ${patrol_no} untuk shift ini sudah dikirim`, duplicate: true };
  }

  const upload = await stampedUpload(
    photo,
    input.captured_at,
    `${guard.name} · Patroli ${patrol_no} · Foto 1/${PATROL_PHOTOS}`
  );
  const photo_path = `patrol/${guard_id}/${Date.now()}-${crypto.randomUUID()}.${upload.ext}`;
  const { error: uploadError } = await admin.storage
    .from("bukti-kehadiran")
    .upload(photo_path, upload.body, { contentType: upload.contentType });
  if (uploadError) return { error: "Gagal mengunggah foto: " + uploadError.message };

  const { error } = await admin.from("security_patrols").insert({
    guard_id,
    shift_date,
    shift_type,
    report,
    photo_path,
    captured_at: parseCapturedAt(input.captured_at),
    client_id,
    patrol_no,
    replaces_guard_id: await parseReplaces(input.replaces_guard_id, guard_id),
  });
  if (error) {
    await admin.storage.from("bukti-kehadiran").remove([photo_path]);
    if (error.code === "23505") {
      return { error: `Patroli ${patrol_no} untuk shift ini sudah dikirim`, duplicate: true };
    }
    return { error: error.message };
  }
  return {};
}

// Laporan Patroli needs PATROL_PHOTOS photos. Photo 1 comes with the report
// itself (savePatrol); the app then sends photos 2–5 here one at a time,
// identified by the report's client_id. Same PIN check as the report.
export const PATROL_PHOTOS = 5;

export async function savePatrolPhoto(input: {
  guard_id: string;
  pin: string;
  client_id: string;
  position: string;
  photo: File | null;
  captured_at?: string;
}): Promise<Result> {
  const position = Number(input.position);
  if (!Number.isInteger(position) || position < 2 || position > PATROL_PHOTOS) {
    return { error: "Nomor foto tidak valid" };
  }
  if (!input.client_id) return { error: "Laporan patroli tidak dikenal" };
  if (!input.photo || input.photo.size === 0) return { error: "Foto wajib diisi" };
  const guard = await verifyGuard(input.guard_id, input.pin);
  if (!guard) return { error: "Nama atau PIN salah" };

  const admin = createAdminClient();
  const { data: patrol } = await admin
    .from("security_patrols")
    .select("id, patrol_no")
    .eq("client_id", input.client_id.slice(0, 100))
    .eq("guard_id", input.guard_id)
    .maybeSingle<{ id: string; patrol_no: number }>();
  if (!patrol) return { error: "Laporan patroli belum terkirim" };

  const { data: existing } = await admin
    .from("security_patrol_photos")
    .select("id")
    .eq("patrol_id", patrol.id)
    .eq("position", position)
    .maybeSingle();
  if (existing) return { error: `Foto ${position} sudah terkirim`, duplicate: true, resend: true };

  const upload = await stampedUpload(
    input.photo,
    input.captured_at,
    `${guard.name} · Patroli ${patrol.patrol_no} · Foto ${position}/${PATROL_PHOTOS}`
  );
  const path = `patrol/${input.guard_id}/${Date.now()}-${position}-${crypto.randomUUID()}.${upload.ext}`;
  const { error: uploadError } = await admin.storage
    .from("bukti-kehadiran")
    .upload(path, upload.body, { contentType: upload.contentType });
  if (uploadError) return { error: "Gagal mengunggah foto: " + uploadError.message };

  const { error } = await admin.from("security_patrol_photos").insert({
    patrol_id: patrol.id,
    position,
    photo_path: path,
    captured_at: parseCapturedAt(input.captured_at),
  });
  if (error) {
    await admin.storage.from("bukti-kehadiran").remove([path]);
    if (error.code === "23505") {
      return { error: `Foto ${position} sudah terkirim`, duplicate: true, resend: true };
    }
    return { error: error.message };
  }
  return {};
}

// ── Grace dispatch: a LotLogic driver is texted to boot (apartments) ────
//
// Gabe, 2026-11-11: at an apartment a car the camera sees that is not a
// resident has 15 minutes (what the sign says) to register. At 10 minutes,
// a clock only we see, if it has not registered and has not been seen
// leaving, a LotLogic driver is texted to come boot it. Registration or an
// exit cancels the dispatch with a stand-down text. The office sees a red
// "Dispatched" mark on the car until then. Dispatches go to LotLogic's own
// drivers, never to the tow partner.
//
// How it sits in the sweep (index.ts, every minute):
//   registrationTransition → bootRegistrations → bootDispatch → graceExpiry …
//   … sweepPendingStandDowns (excludes these rows) → bootStandDowns → closeExpired
//
// Markers, so nothing else in the pipeline treats these as partner tows:
//   alpr_violations.action_channel = 'boot_sms'   (this is a boot dispatch)
//   dispatched_at + sms_sent_at set at insert     (dispatchPendingViolations
//                                                  never emails the partner)
//   left_before_tow_email_sent_at                 (the stand-down went out)
// No migration: every column already exists.
//
// Guards the review asked for (2026-11-11):
//   • Only a property with an active exit-facing camera dispatches. With an
//     entry camera alone, a car leaving inside the 15-minute dedup window is
//     re-read as "still here", so "not seen leaving" could never be true and
//     a driver would roll out to an empty space.
//   • The text carries the time before which the sign forbids a boot
//     (entered + 15 min) and tells the driver to re-check the car.
//   • A dispatch nobody resolves goes stale after BOOT_STALE_HOURS and is
//     dismissed, so the session closes instead of hanging open for days.
//   • Registration matching is the same fuzzy rule the entry uses
//     (plate_identity "registered"), over visitor passes AND resident plates.
//   • Driver roster: BOOT_DRIVER_PHONES (comma-separated). Empty = the
//     feature is off and nothing here runs, so no session is ever claimed
//     with nobody to text. The backend's inbound SMS webhook authorizes
//     DONE-<id> replies against the same list.
//
// Guards added after the Norman Lofts analysis (2026-11-28):
//   • Go-live. A property dispatches only once its go_live_date has come
//     (Eastern), and only for cars that entered at or after 00:00 Eastern that
//     day. No go_live_date = not live = no dispatch. The property half is in
//     the query, before the limit, so a not-yet-live backlog cannot fill the
//     tick and starve live properties. ~29 grace sessions at Norman before its
//     go-live would otherwise have sent false boot texts.
//   • Lateness ceiling. A dispatch more than BOOT_MAX_LATE_MINUTES past due
//     (the dispatch minute, or the end of the pause that held it) is not sent:
//     the sweep runs every minute, so that late means the feature was off, the
//     property was not live or the sweep was down, and the car has likely left
//     unseen (the exit camera reads only ~20% of exits). It stays in grace.
//     A pause counts only if the car fell due inside it; a car already
//     overdue when a later pause began is not made fresh by that pause's end.
//   • Nothing that cannot go out this tick takes a row of the 10-row limit:
//     not live, no exit camera and too late are all filtered in SQL, and cars
//     a pause held (entered long ago, due now) are read first.
//
// Guards added for Norman Lofts go-live (2026-11-30). Its exit camera reads
// about 12% of departing cars (7% at night), so "not seen leaving" mostly
// means "missed", not "still here":
//   • Per-property opt-in. BOOT_PROPERTY_IDS (comma-separated property ids)
//     names the properties that dispatch, on top of BOOT_DRIVER_PHONES.
//     Unset or empty = no property dispatches. index.ts always passes the
//     list; `propertyIds` absent is only for callers that filter elsewhere.
//   • Age cap. A car that entered more than BOOT_MAX_AGE_MINUTES ago is never
//     dispatched, unless an enforcement pause held its dispatch (heldByPause,
//     the same exception the lateness ceiling has). Filtered in SQL too.
//   • Seen at the exit. A visit with an exit read attached to it
//     (plate_events event_type 'exit', session_id = the visit, at or after
//     entry) is never dispatched: camera-snapshot's 90 s apartment parking
//     buffer records such a read without closing the visit
//     (sweepQuickApartmentExits closes it once confirmed). The candidate
//     reads are paged, so those rows cannot fill the 10-row tick either.

import type { SupabaseClient } from "@supabase/supabase-js";
import { makeSmsGate, type SmsGate } from "../_shared/sms_consent.ts";
import { sameVehicle } from "../camera-snapshot/plate_identity.ts";
import { excludePaused, heldThroughPause, type PauseRead } from "../_shared/pause.ts";
import { GO_LIVE_TZ, startOfDayET, todayET } from "../_shared/go_live.ts";
export { GO_LIVE_TZ, startOfDayET, todayET };

export const GRACE_DISPATCH_MINUTES_DEFAULT = 10;
export const SIGN_WINDOW_MINUTES = 15;
export const BOOT_CHANNEL = "boot_sms";
export const BOOT_STALE_HOURS_DEFAULT = 6;
export const BOOT_MAX_PER_TICK = 10;
export const BOOT_MAX_LATE_MINUTES_DEFAULT = 30;
export const BOOT_MAX_AGE_MINUTES_DEFAULT = 60;

export type BootDeps = {
  db: SupabaseClient;
  phones: string[];
  twilio: { accountSid: string; authToken: string; from: string } | null;
  now?: Date;
  dispatchMinutes?: number;
  staleHours?: number;
  /** A dispatch more than this many minutes past due is not sent (BOOT_MAX_LATE_MINUTES_DEFAULT). */
  maxLateMinutes?: number;
  send?: (to: string, body: string, mediaUrls: string[]) => Promise<{ ok: boolean; status: number; error?: string }>;
  /**
   * SMS consent gate (_shared/sms_consent.ts). Real Twilio sends always go through one:
   * this, or makeSmsGate(db) when absent. A number with no opt-in on record is skipped.
   */
  smsGate?: SmsGate;
  /** The tick's enforcement-pause read (_shared/pause.ts). Absent = no pause filter. */
  pauses?: PauseRead;
  /**
   * Properties opted in to boot dispatch (BOOT_PROPERTY_IDS). An empty list
   * dispatches nothing. index.ts always passes it; absent = no opt-in filter.
   */
  propertyIds?: string[];
  /** A car that entered more than this many minutes ago is not dispatched unless a pause held it (BOOT_MAX_AGE_MINUTES_DEFAULT). */
  maxAgeMinutes?: number;
};

/** "+1 (971) 295-7521", "9712957521" → "+19712957521"; junk → null. */
export function normalizePhone(raw: string): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
  return null;
}

/** BOOT_DRIVER_PHONES="+19712957521, 704-555-0100" → ["+19712957521", "+17045550100"]. */
export function parsePhoneList(env: string | undefined | null): string[] {
  const out: string[] = [];
  for (const part of String(env ?? "").split(",")) {
    const n = normalizePhone(part);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * BOOT_PROPERTY_IDS=" ID1 ,,id1" → ["id1"] (lower-case, trimmed, de-duplicated).
 * Only uuids are kept: plate_sessions.property_id is a uuid, and one junk
 * entry (a quoted value, a property name, a trailing comment) would make
 * PostgREST reject bootDispatch's read (22P02) every tick. Each dropped
 * entry is logged.
 */
export function parsePropertyIdList(env: string | undefined | null): string[] {
  const out: string[] = [];
  for (const part of String(env ?? "").split(",")) {
    const id = part.trim().toLowerCase();
    if (!id) continue;
    if (!UUID_RE.test(id)) { console.error(`BOOT_PROPERTY_IDS: dropped "${part.trim()}" (not a property uuid)`); continue; }
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** The reply id a driver types: the first 12 hex characters of the violation id, upper-case. */
export function shortId(violationId: string): string {
  return String(violationId).replace(/-/g, "").slice(0, 12).toUpperCase();
}

function clockET(iso: string | null | undefined): string {
  if (!iso) return "?";
  try {
    return new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  } catch {
    return "?";
  }
}

const dayET = (t: Date) => t.toLocaleDateString("en-US", { timeZone: "America/New_York" });

/** "7:00 PM" when `iso` falls on the same Eastern day as `now`, else "Fri 7:00 PM" (a car held by a pause can be days old). */
function clockETFrom(iso: string | null | undefined, now: Date): string {
  if (!iso) return "?";
  const t = new Date(iso);
  if (!Number.isFinite(t.getTime())) return "?";
  if (dayET(t) === dayET(now)) return clockET(iso);
  const day = t.toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short" });
  return `${day} ${clockET(iso)}`;
}

/** When the posted window ends: entered_at + 15 min. The driver may not boot before it. */
export function bootAllowedAfter(enteredAtIso: string): string {
  return new Date(new Date(enteredAtIso).getTime() + SIGN_WINDOW_MINUTES * 60_000).toISOString();
}

export type BootContext = {
  propertyName: string;
  address: string | null;
  plate: string;
  enteredAt: string;
  minutesHere: number;
  violationId: string;
  /**
   * Set when an enforcement pause held this dispatch: the pause's end. A pause
   * holds only what was not yet sent (Gabe, 2026-11-17); a car texted before
   * the pause was texted then, never again, so this line is only on texts the
   * pause held, which go out once, at its end.
   */
  pauseEndedAt?: string | null;
};

/** The dispatch text. Short, every line a fact the driver acts on. */
export function bootMessage(c: BootContext): string {
  const id = shortId(c.violationId);
  const now = new Date(new Date(c.enteredAt).getTime() + c.minutesHere * 60_000);
  return [
    `LotLogic: [BOOT] ${c.propertyName}`,
    `Plate ${c.plate}`,
    `In since ${clockETFrom(c.enteredAt, now)} (${c.minutesHere}m). No parking pass.`,
    ...(c.pauseEndedAt ? [`Held by an enforcement pause that ended at ${clockETFrom(c.pauseEndedAt, now)}. It may have left unseen.`] : []),
    ...(c.address ? [c.address] : []),
    `Do not boot before ${clockETFrom(bootAllowedAfter(c.enteredAt), now)}. Check it is still there and still unregistered.`,
    `Reply DONE-${id} when booted, GONE-${id} if it left.`,
  ].join("\n");
}

/** The stand-down text: the car registered, or it was seen leaving. */
export function standDownMessage(c: Omit<BootContext, "minutesHere" | "enteredAt"> & { reason: "registered" | "left"; at: string }): string {
  const id = shortId(c.violationId);
  const why = c.reason === "registered"
    ? `registered a parking pass at ${clockET(c.at)}`
    : `was seen leaving at ${clockET(c.at)}`;
  return [`LotLogic: [STAND DOWN] ${c.propertyName}`, `Plate ${c.plate} ${why}. Do not boot.`, `Ref ${id}`].join("\n");
}

/**
 * The go-live gate for one session: the property has a go_live_date, it is
 * today or earlier (Eastern), and the car entered at or after 00:00 Eastern
 * that day. Anything missing or unreadable fails closed.
 */
export function liveForSession(goLiveDate: string | null | undefined, enteredAtIso: string, now: Date): boolean {
  if (!goLiveDate) return false;
  const day = String(goLiveDate).slice(0, 10);
  if (day > todayET(now)) return false;
  const start = startOfDayET(day);
  if (!start) return false;
  const entered = new Date(enteredAtIso).getTime();
  return Number.isFinite(entered) && entered >= new Date(start).getTime();
}

/** True when the session has sat in grace for the dispatch window. */
export function pastDispatchWindow(enteredAtIso: string, now: Date, minutes: number): boolean {
  const t = new Date(enteredAtIso).getTime();
  return Number.isFinite(t) && now.getTime() - t >= minutes * 60_000;
}

const norm = (s: unknown) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The entry's own rule: exact, or anchored-similar (one confusable edit, same length). */
export function plateCovers(registered: unknown, sessionPlate: string): boolean {
  const a = norm(registered);
  return !!a && !!sessionPlate && sameVehicle(a, sessionPlate, { kind: "registered" }).same;
}

const TWILIO_API_BASE = "https://api.twilio.com/2010-04-01";

export function makeTwilioSender(t: { accountSid: string; authToken: string; from: string }) {
  return async (to: string, body: string, mediaUrls: string[]) => {
    const form = new URLSearchParams();
    form.set("To", to);
    form.set("From", t.from);
    form.set("Body", body);
    for (const m of mediaUrls) form.append("MediaUrl", m);
    const res = await fetch(`${TWILIO_API_BASE}/Accounts/${t.accountSid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: `Basic ${btoa(`${t.accountSid}:${t.authToken}`)}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const text = await res.text().catch(() => "");
    return { ok: res.status >= 200 && res.status < 300, status: res.status, error: res.ok ? undefined : text.slice(0, 200) };
  };
}

async function sendToAll(deps: BootDeps, body: string, mediaUrls: string[]): Promise<{ sent: number; error: string | null }> {
  const send = deps.send ?? (deps.twilio ? makeTwilioSender(deps.twilio) : null);
  if (!send) return { sent: 0, error: "no_twilio" };
  // A real Twilio sender is never used without the consent gate.
  const gate = deps.smsGate ?? (deps.send ? null : makeSmsGate(deps.db));
  let sent = 0;
  let error: string | null = null;
  for (const phone of deps.phones) {
    try {
      const allowed = gate ? await gate(phone, body) : { to: phone, body };
      if (!allowed) { error = error ?? "no_sms_consent"; continue; }
      const r = await send(allowed.to, allowed.body, mediaUrls);
      if (r.ok) sent++;
      else error = `${r.status} ${r.error ?? ""}`.trim();
    } catch (e) {
      error = String(e).slice(0, 200);
    }
  }
  return { sent, error: sent > 0 ? null : (error ?? "unknown") };
}

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

export const isExitCamera = (c: { orientation: string | null; exit_order: number | null }) => c.orientation === "exit" || c.exit_order === 2;

/** Properties that may dispatch: an active camera that sees cars leave. Cached per tick. */
export async function exitCameraProperties(db: SupabaseClient, propertyIds: string[]): Promise<Set<string>> {
  if (propertyIds.length === 0) return new Set();
  const { data, error } = await db
    .from("alpr_cameras")
    .select("property_id,orientation,exit_order")
    .eq("active", true)
    .in("property_id", propertyIds);
  if (error) throw error;
  const ok = new Set<string>();
  for (const c of (data ?? []) as Array<{ property_id: string; orientation: string | null; exit_order: number | null }>) {
    if (isExitCamera(c)) ok.add(c.property_id);
  }
  return ok;
}

/** Every property with an active exit-facing camera (the camera table is small). */
async function allExitCameraProperties(db: SupabaseClient): Promise<Set<string>> {
  const { data, error } = await db.from("alpr_cameras").select("property_id,orientation,exit_order").eq("active", true);
  if (error) throw error;
  const ok = new Set<string>();
  for (const c of (data ?? []) as Array<{ property_id: string; orientation: string | null; exit_order: number | null }>) {
    if (isExitCamera(c)) ok.add(c.property_id);
  }
  return ok;
}

type GraceRow = {
  id: string; property_id: string; normalized_plate: string; plate_text: string; entered_at: string;
  entry_plate_event_id: string;
  properties: GraceProperty | GraceProperty[];
};
type GraceProperty = { property_type: string; name: string | null; address: string | null; go_live_date: string | null };

/** Same tolerant parse as _shared/pause.ts ("2026-11-11 19:00:00+00" too). */
const isoMs = (iso: string | null | undefined) => (iso ? Date.parse(String(iso).replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")) : NaN);

/**
 * The end of the pause that held this dispatch, or null. Held means the
 * dispatch fell due inside the paused span (from <= due < end), not merely
 * before its end: a car already overdue when a later pause began was never
 * held by it, and its end must not make the car look fresh again.
 */
export function heldByPause(pauses: PauseRead | undefined, propertyId: string, dueAt: string): string | null {
  if (!pauses?.ok) return null;
  const end = heldThroughPause(pauses, propertyId, dueAt);
  const from = isoMs(pauses.recentlyEndedFrom?.get(propertyId));
  return end && Number.isFinite(from) && from <= isoMs(dueAt) ? end : null;
}

/** Rows read for the skip tallies each tick (a diagnostic, so capped). */
const BOOT_TALLY_ROWS = 50;
/** Candidate reads are paged this many rows at a time, up to BOOT_SCAN_MAX_ROWS per read. */
const BOOT_PAGE_ROWS = 50;
const BOOT_SCAN_MAX_ROWS = 500;

/**
 * A buffered exit-camera read stored as event_type 'paired_read' (the entry
 * camera read the same car within camera-snapshot's 10 s direction window)
 * counts as the car leaving only this long after entry: the keypad
 * paired_reads in production data come 3-20 s after entry, departures 60 s+.
 */
export const PAIRED_EXIT_MIN_SECONDS = 20;

/**
 * Does one read attached to a visit count as the car seen leaving? An 'exit'
 * read at or after entry (as before), or (review fix, 2026-11-30) a
 * 'paired_read' from an exit camera at least PAIRED_EXIT_MIN_SECONDS after
 * entry. A row without event_type is an exit read (older callers).
 */
export function countsAsExitRead(r: { event_type?: string | null; camera_id?: string | null; created_at: string }, enteredMs: number, exitCameras: Set<string>): boolean {
  const at = isoMs(r.created_at);
  if (!Number.isFinite(at)) return false;
  const type = r.event_type ?? "exit";
  if (type === "exit") return !Number.isFinite(enteredMs) || at >= enteredMs;
  if (type !== "paired_read") return false;
  return !!r.camera_id && exitCameras.has(r.camera_id) && Number.isFinite(enteredMs) && at - enteredMs >= PAIRED_EXIT_MIN_SECONDS * 1000;
}

/**
 * The visits among `rows` that have an exit read attached at or after their
 * entry: camera-snapshot's apartment parking buffer stores such a read on the
 * visit without closing it, as 'exit' or, when the entry camera read the car
 * just before, as 'paired_read' (countsAsExitRead). A failed read fails
 * closed: every visit asked about counts as seen at the exit this tick (no
 * text goes out for it).
 */
export async function visitsWithExitRead(db: SupabaseClient, rows: Array<{ id: string; entered_at: string }>): Promise<Set<string>> {
  const out = new Set<string>();
  if (rows.length === 0) return out;
  const entered = new Map(rows.map(r => [r.id, isoMs(r.entered_at)]));
  const failClosed = (error: unknown) => {
    console.error(`boot_dispatch exit-read lookup failed: ${(error as { message?: string })?.message ?? String(error)}; holding ${rows.length} visits this tick`);
    for (const r of rows) out.add(r.id);
    return out;
  };
  const { data, error } = await db.from("plate_events")
    .select("session_id,created_at,event_type,camera_id")
    .in("event_type", ["exit", "paired_read"])
    .in("session_id", [...entered.keys()]);
  if (error) return failClosed(error);
  const events = (data ?? []) as Array<{ session_id: string | null; created_at: string; event_type?: string | null; camera_id?: string | null }>;
  const pairedCams = [...new Set(events.filter(e => e.event_type === "paired_read" && e.camera_id).map(e => e.camera_id as string))];
  const exitCameras = new Set<string>();
  if (pairedCams.length > 0) {
    const c = await db.from("alpr_cameras").select("id,orientation,exit_order").in("id", pairedCams);
    if (c.error) return failClosed(c.error);
    for (const cam of (c.data ?? []) as Array<{ id: string; orientation: string | null; exit_order: number | null }>) if (isExitCamera(cam)) exitCameras.add(cam.id);
  }
  for (const e of events) {
    const from = entered.get(e.session_id ?? "");
    if (e.session_id && from !== undefined && countsAsExitRead(e, from, exitCameras)) out.add(e.session_id);
  }
  return out;
}

/**
 * Grace sessions at apartments past the dispatch window: claim them to
 * expired, record the violation as a boot dispatch, text the drivers.
 *
 * Every row that can never go out this tick is left out in SQL, before the
 * limit, so it cannot fill the tick and starve one that can: a paused
 * property, a property not yet live (no go_live_date, or one after today
 * Eastern), a property with no exit camera, and a car more than
 * maxLateMinutes past due. Cars a pause held (due inside a span that ended
 * within maxLateMinutes) are read first, per property, since they entered
 * long ago but are due now. All of those stay untouched in grace; the first
 * run after a pause ends picks its cars up. An unknown pause state holds
 * every apartment. The skipped_* counts come from one capped read of the
 * waiting cars at live apartments.
 */
export async function bootDispatch(deps: BootDeps): Promise<{ dispatched: number; failed: number; skipped_no_exit_camera: number; skipped_not_live: number; skipped_too_late: number; skipped_too_old: number; skipped_exit_read: number }> {
  const out = { dispatched: 0, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 };
  if (deps.phones.length === 0) return out;
  // Per-property opt-in: an empty list dispatches nothing.
  const optedIn = deps.propertyIds ? new Set(deps.propertyIds.map(id => String(id).toLowerCase())) : null;
  if (optedIn && optedIn.size === 0) return out;
  const { db } = deps;
  const now = deps.now ?? new Date();
  const minutes = deps.dispatchMinutes ?? GRACE_DISPATCH_MINUTES_DEFAULT;
  const minutesMs = minutes * 60_000;
  // A junk env value (NaN) would never compare as late; fall back to the default instead.
  const maxLateMinutes = Number.isFinite(deps.maxLateMinutes) ? deps.maxLateMinutes! : BOOT_MAX_LATE_MINUTES_DEFAULT;
  const maxLateMs = maxLateMinutes * 60_000;
  const maxAgeMinutes = Number.isFinite(deps.maxAgeMinutes) ? deps.maxAgeMinutes! : BOOT_MAX_AGE_MINUTES_DEFAULT;
  const maxAgeMs = maxAgeMinutes * 60_000;
  const cutoff = new Date(now.getTime() - minutesMs).toISOString();
  // A car that entered before this is more than maxLateMinutes past its dispatch
  // minute, or more than maxAgeMinutes old (whichever floor is later).
  const freshFloor = new Date(Math.max(now.getTime() - minutesMs - maxLateMs, now.getTime() - maxAgeMs)).toISOString();
  const base = () => {
    let q = db
      .from("plate_sessions")
      .select("id,property_id,normalized_plate,plate_text,entered_at,entry_plate_event_id,properties!inner(property_type,name,address,go_live_date)")
      .eq("state", "grace")
      .is("exited_at", null)
      .is("exit_hinted_at", null)
      .is("violation_id", null)
      .lt("entered_at", cutoff)
      .eq("properties.property_type", "apartment");
    if (deps.pauses) q = excludePaused(q, deps.pauses, "properties.property_type");
    // Opt-in: in SQL, before the limit.
    if (optedIn) q = q.in("property_id", [...optedIn]);
    // Go-live, property half: in SQL, before the limit.
    return q.not("properties.go_live_date", "is", null).lte("properties.go_live_date", todayET(now));
  };
  const rowsOf = (r: { data: unknown; error: unknown }): GraceRow[] => {
    if (r.error) throw r.error;
    return ((r.data ?? []) as GraceRow[]).filter(s => one(s.properties)?.property_type === "apartment");
  };

  const canDispatch = await allExitCameraProperties(db);
  if (optedIn) for (const pid of [...canDispatch]) if (!optedIn.has(pid)) canDispatch.delete(pid);
  // Visits seen at the exit (visitsWithExitRead), filled before verdict() reads them.
  const exitRead = new Set<string>();
  const checked = new Set<string>();
  const loadExitReads = async (found: GraceRow[]) => {
    const todo = found.filter(s => !checked.has(s.id));
    for (const s of todo) checked.add(s.id);
    for (const id of await visitsWithExitRead(db, todo)) exitRead.add(id);
  };
  // Whether one car goes out now, and if not, which tally it counts in.
  const verdict = (s: GraceRow): { skip: "not_live" | "no_exit_camera" | "too_late" | "too_old" | "exit_read" | "wait" } | { pauseEndedAt: string | null } => {
    if (!pastDispatchWindow(s.entered_at, now, minutes)) return { skip: "wait" };
    if (!liveForSession(one(s.properties)?.go_live_date, s.entered_at, now)) return { skip: "not_live" };
    if (!canDispatch.has(s.property_id)) return { skip: "no_exit_camera" };
    // Due at the dispatch minute, or at the end of the pause that held it.
    const dueAt = new Date(isoMs(s.entered_at) + minutesMs).toISOString();
    const pauseEndedAt = heldByPause(deps.pauses, s.property_id, dueAt);
    const dueMs = isoMs(pauseEndedAt ?? dueAt);
    // Unreadable = too late (fail closed).
    if (!Number.isFinite(dueMs) || now.getTime() - dueMs > maxLateMs) return { skip: "too_late" };
    // Age cap: only a car a pause held may be older than maxAgeMinutes.
    if (!pauseEndedAt && now.getTime() - isoMs(s.entered_at) > maxAgeMs) return { skip: "too_old" };
    if (exitRead.has(s.id) || !checked.has(s.id)) return { skip: "exit_read" };
    return { pauseEndedAt };
  };

  // The tallies: one capped read of the cars waiting at live apartments.
  const tally = rowsOf(await base().order("entered_at", { ascending: false }).limit(BOOT_TALLY_ROWS));
  await loadExitReads(tally);
  for (const s of tally) {
    const v = verdict(s);
    if ("skip" in v && v.skip !== "wait") out[`skipped_${v.skip}`]++;
  }

  const bootable = [...canDispatch];
  // Only cars that can go out now take one of the tick's slots (review 2026-11-28:
  // pre-go-live cars held through a pause must not fill the tick and starve others).
  const rows: GraceRow[] = [];
  const take = (found: GraceRow[]) => {
    for (const s of found) {
      if (rows.length >= BOOT_MAX_PER_TICK) return;
      if (rows.some(r => r.id === s.id) || "skip" in verdict(s)) continue;
      rows.push(s);
    }
  };
  // Page through one candidate read until the tick is full: rows that cannot go
  // out (a visit seen at the exit, say) are dropped after the read, so a single
  // limited read could fill with them and starve the rest.
  const scan = async (q: () => { range: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }> }) => {
    for (let from = 0; from < BOOT_SCAN_MAX_ROWS && rows.length < BOOT_MAX_PER_TICK; from += BOOT_PAGE_ROWS) {
      const page = rowsOf(await q().range(from, from + BOOT_PAGE_ROWS - 1));
      await loadExitReads(page);
      take(page);
      if (page.length < BOOT_PAGE_ROWS) return;
    }
  };
  if (bootable.length > 0) {
    // Held by a pause that ended within maxLateMinutes: due inside its span.
    if (deps.pauses?.ok) {
      for (const [pid, end] of deps.pauses.recentlyEnded) {
        const endMs = isoMs(end), fromMs = isoMs(deps.pauses.recentlyEndedFrom?.get(pid));
        if (!canDispatch.has(pid) || deps.pauses.active.has(pid)) continue;
        if (!Number.isFinite(endMs) || !Number.isFinite(fromMs) || now.getTime() - endMs > maxLateMs) continue;
        // Newest first, so cars from before go-live (the oldest) sort last.
        await scan(() => base().eq("property_id", pid)
          .gte("entered_at", new Date(fromMs - minutesMs).toISOString())
          .lt("entered_at", new Date(endMs - minutesMs).toISOString())
          .order("entered_at", { ascending: false }));
      }
    }
    // Then cars due within maxLateMinutes, newest first.
    const room = BOOT_MAX_PER_TICK - rows.length;
    if (room > 0) {
      await scan(() => base().in("property_id", bootable)
        .gte("entered_at", freshFloor)
        .order("entered_at", { ascending: false }));
    }
  }

  for (const s of rows) {
    const prop = one(s.properties)!;
    const v = verdict(s);
    if ("skip" in v) continue; // take() let only sendable cars in; tallied above
    const { pauseEndedAt } = v;
    // Claim first; another tick, the camera, or a registration may have moved it.
    const claim = await db.from("plate_sessions")
      .update({ state: "expired", updated_at: now.toISOString() })
      .eq("id", s.id).eq("state", "grace").is("exited_at", null).is("violation_id", null)
      .select("id");
    if (claim.error) throw claim.error;
    if (!claim.data || claim.data.length === 0) continue;

    const minutesHere = Math.max(0, Math.round((now.getTime() - new Date(s.entered_at).getTime()) / 60_000));
    const nowIso = now.toISOString();
    const vIns = await db.from("alpr_violations").insert({
      property_id: s.property_id,
      plate_event_id: s.entry_plate_event_id,
      plate_text: s.plate_text,
      status: "dispatched",
      violation_type: "unregistered",
      session_id: s.id,
      action_channel: BOOT_CHANNEL,
      dispatched_at: nowIso,
      sms_sent_at: nowIso,
      dispatch_attempts: 1,
      notes: `Boot dispatch to LotLogic drivers at ${minutes} min with no parking pass. Sign window ${SIGN_WINDOW_MINUTES} min: boot allowed after ${bootAllowedAfter(s.entered_at)}. Entered ${s.entered_at}. cron-sessions-sweep.`,
    }).select("id").single();
    if (vIns.error) throw vIns.error;
    const violationId = vIns.data.id as string;
    const sUpd = await db.from("plate_sessions").update({ violation_id: violationId, updated_at: nowIso }).eq("id", s.id);
    if (sUpd.error) throw sUpd.error;

    const { data: ev } = await db.from("plate_events").select("image_url").eq("id", s.entry_plate_event_id).maybeSingle();
    const photo = (ev as { image_url?: string | null } | null)?.image_url ?? null;
    const body = bootMessage({
      propertyName: prop.name || "Property", address: prop.address ?? null, plate: s.plate_text,
      enteredAt: s.entered_at, minutesHere, violationId, pauseEndedAt,
    });
    const r = await sendToAll(deps, body, photo ? [photo] : []);
    if (r.sent > 0) {
      out.dispatched++;
      console.log(`boot_dispatch violation=${violationId} session=${s.id} drivers=${r.sent}`);
    } else {
      out.failed++;
      await db.from("alpr_violations").update({ status: "dispatch_failed", last_dispatch_error: r.error }).eq("id", violationId);
      console.warn(`boot_dispatch SMS failed violation=${violationId} err=${r.error}`);
    }
  }
  return out;
}

type BootViolation = {
  id: string; session_id: string | null; property_id: string; plate_text: string; left_before_tow_at: string | null; dispatched_at: string | null;
  plate_sessions: { id: string; normalized_plate: string; exited_at: string | null; state: string } | { id: string; normalized_plate: string; exited_at: string | null; state: string }[] | null;
  properties: { name: string | null; address: string | null } | { name: string | null; address: string | null }[] | null;
};

async function openBootViolations(db: SupabaseClient): Promise<BootViolation[]> {
  const { data, error } = await db
    .from("alpr_violations")
    .select("id,session_id,property_id,plate_text,left_before_tow_at,dispatched_at,plate_sessions!alpr_violations_session_id_fkey(id,normalized_plate,exited_at,state),properties(name,address)")
    .eq("action_channel", BOOT_CHANNEL)
    .eq("status", "dispatched")
    .is("left_before_tow_email_sent_at", null)
    .limit(50);
  if (error) throw error;
  return (data ?? []) as BootViolation[];
}

async function standDown(deps: BootDeps, v: BootViolation, reason: "registered" | "left" | "stale", at: string, patch: Record<string, unknown>) {
  const prop = one(v.properties);
  const nowIso = (deps.now ?? new Date()).toISOString();
  // Claim the row before any text goes out: two ticks must not both stand down.
  const upd = await deps.db.from("alpr_violations")
    .update({ ...patch, left_before_tow_email_sent_at: nowIso })
    .eq("id", v.id).eq("status", "dispatched")
    .select("id");
  if (upd.error) throw upd.error;
  if (!upd.data || upd.data.length === 0) return false;
  if (reason === "stale") {
    console.log(`boot_stale violation=${v.id} dismissed after ${deps.staleHours ?? BOOT_STALE_HOURS_DEFAULT}h with no reply`);
    return true;
  }
  const body = standDownMessage({ propertyName: prop?.name || "Property", address: prop?.address ?? null, plate: v.plate_text, violationId: v.id, reason, at });
  const r = await sendToAll(deps, body, []);
  console.log(`boot_stand_down violation=${v.id} reason=${reason} drivers=${r.sent}${r.error ? ` err=${r.error}` : ""}`);
  return true;
}

/**
 * A live visitor pass or approved resident plate at the property that covers
 * the plate, by the entry's fuzzy rule, over the front and back plate.
 */
export async function findCoveringPass(db: SupabaseClient, propertyId: string, plate: string, now: Date): Promise<{ kind: "pass" | "resident"; id: string } | null> {
  const { data: passes } = await db.from("visitor_passes")
    .select("id,plate_text,back_plate,valid_from,valid_until,cancelled_at,status")
    .eq("property_id", propertyId).is("cancelled_at", null).in("status", ["active", "approved"]);
  const pass = (passes ?? []).find((p: { plate_text?: string; back_plate?: string | null; valid_from?: string; valid_until?: string }) => {
    if (!plateCovers(p.plate_text, plate) && !plateCovers(p.back_plate, plate)) return false;
    if (p.valid_from && new Date(p.valid_from) > now) return false;
    return !!p.valid_until && new Date(p.valid_until) > now;
  });
  if (pass) return { kind: "pass", id: pass.id };
  const { data: res } = await db.from("resident_plates").select("id,plate_text,back_plate,status,active")
    .eq("property_id", propertyId).eq("active", true);
  const resident = (res ?? []).find((r: { plate_text?: string; back_plate?: string | null; status?: string }) =>
    (r.status ?? "approved") === "approved"
    && (plateCovers(r.plate_text, plate) || plateCovers(r.back_plate, plate)));
  return resident ? { kind: "resident", id: resident.id } : null;
}

/**
 * A dispatched car that now holds a pass: back to registered / resident,
 * the violation dismissed, the drivers stood down. Same fuzzy plate rule
 * as the entry, over visitor passes and resident plates.
 */
export async function bootRegistrations(deps: BootDeps): Promise<number> {
  if (deps.phones.length === 0) return 0;
  const { db } = deps;
  const now = deps.now ?? new Date();
  let count = 0;
  for (const v of await openBootViolations(db)) {
    const sess = one(v.plate_sessions);
    if (!sess || sess.exited_at || sess.state !== "expired") continue;
    const cover = await findCoveringPass(db, v.property_id, sess.normalized_plate, now);
    if (!cover) continue;
    const nowIso = now.toISOString();
    const flip = await db.from("plate_sessions").update({
      state: cover.kind === "pass" ? "registered" : "resident",
      ...(cover.kind === "pass" ? { visitor_pass_id: cover.id } : { resident_plate_id: cover.id }),
      updated_at: nowIso,
    }).eq("id", sess.id).eq("state", "expired").select("id");
    if (flip.error) throw flip.error;
    if (!flip.data || flip.data.length === 0) continue;
    if (await standDown(deps, v, "registered", nowIso, {
      status: "dismissed", action_taken: "no_tow", action_channel: BOOT_CHANNEL, action_at: nowIso, resolved_at: nowIso,
    })) count++;
  }
  return count;
}

/**
 * A dispatched car that was seen leaving (either exit path): the drivers
 * stood down, the violation dismissed. A dispatch nobody resolved within
 * BOOT_STALE_HOURS is dismissed without a text, so its session can close.
 */
export async function bootStandDowns(deps: BootDeps): Promise<{ stood_down: number; stale: number }> {
  const out = { stood_down: 0, stale: 0 };
  if (deps.phones.length === 0) return out;
  const { db } = deps;
  const now = deps.now ?? new Date();
  const staleMs = (deps.staleHours ?? BOOT_STALE_HOURS_DEFAULT) * 3_600_000;
  for (const v of await openBootViolations(db)) {
    const sess = one(v.plate_sessions);
    const leftAt = v.left_before_tow_at ?? sess?.exited_at ?? null;
    const nowIso = now.toISOString();
    if (leftAt) {
      if (await standDown(deps, v, "left", leftAt, {
        status: "dismissed", action_taken: "no_tow", action_channel: BOOT_CHANNEL, action_at: nowIso, resolved_at: nowIso,
        left_before_tow_at: v.left_before_tow_at ?? leftAt,
      })) out.stood_down++;
      continue;
    }
    const dispatchedMs = v.dispatched_at ? new Date(v.dispatched_at).getTime() : NaN;
    if (Number.isFinite(dispatchedMs) && now.getTime() - dispatchedMs >= staleMs) {
      if (await standDown(deps, v, "stale", nowIso, {
        status: "dismissed", action_taken: "no_tow", action_channel: BOOT_CHANNEL, action_at: nowIso, resolved_at: nowIso,
        last_dispatch_error: "stale: no driver reply",
      })) out.stale++;
    }
  }
  return out;
}

// Sensor puck audio clips in the portal (docs/boot-00-sensor-puck.md "Audio in the Enforcement tab").
// Pure: no database, so audio.test.ts covers every rule. index.ts does the reads and writes.
//   GET  /audio?boot_id=&since=&until=&trigger=&limit=   clips I can see, newest first, with boot, plate and place
//   POST /audio-url {clip_id, action: play|download}     a 5-minute link, after logging who asked (boot_audio_access)
import { HttpError } from "../_shared/boot.ts";

export const AUDIO_LINK_S = 300;
export const AUDIO_TRIGGERS = ["motion", "talking", "loud", "test", "unknown"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AudioQuery = { bootId: string | null; since: string | null; until: string | null; trigger: string | null; limit: number };

/** GET /audio's query, checked. Bad values are a 400 the screen shows as is. */
export function audioQuery(q: URLSearchParams): AudioQuery {
  const bootId = q.get("boot_id") || null;
  if (bootId && !UUID.test(bootId)) throw new HttpError(400, "bad_boot", "Pick a boot from the list.");
  const time = (k: string) => {
    const v = q.get(k);
    if (!v) return null;
    const t = new Date(v);
    if (Number.isNaN(t.getTime())) throw new HttpError(400, `bad_${k}`, "That date isn't valid.");
    return t.toISOString();
  };
  const trigger = q.get("trigger") || null;
  if (trigger && !(AUDIO_TRIGGERS as readonly string[]).includes(trigger)) throw new HttpError(400, "bad_trigger", "Unknown trigger.");
  const n = Number(q.get("limit") ?? 50);
  const limit = Number.isInteger(n) ? Math.max(1, Math.min(200, n)) : 50;
  return { bootId, since: time("since"), until: time("until"), trigger, limit };
}

/** POST /audio-url's body, checked. */
export function audioUrlBody(body: Record<string, unknown>): { clipId: number; action: "play" | "download" } {
  const clipId = Number(body.clip_id);
  if (!Number.isSafeInteger(clipId) || clipId < 1) throw new HttpError(400, "clip_required", "Pick a clip.");
  return { clipId, action: body.action === "download" ? "download" : "play" };
}

/** Drivers see only boots assigned to them (or to nobody), the same rule as GET /boots. */
export function bootVisible(b: { assigned_member_id: string | null }, me: { role: string; member_id: string | null }) {
  return me.role !== "driver" || !b.assigned_member_id || b.assigned_member_id === me.member_id;
}

export type Fix = { lat: number; lon: number; fix_at: string; source: "report" | "placement" | "boot" };
type Report = { received_at: string; body: { gps?: { lat?: unknown; lon?: unknown; age_s?: unknown } } | null };

/** Where the boot was for a clip. The alert report sends the last known fix and a fresh one follows within about
 *  2 min, so: the report fix taken closest to the trigger, from reports up to 10 min after it. */
export function nearestFix(reports: Report[], recordedAt: string): Fix | null {
  const at = new Date(recordedAt).getTime();
  let best: Fix | null = null, bestGap = Infinity;
  for (const r of reports) {
    const g = r.body?.gps;
    const lat = Number(g?.lat), lon = Number(g?.lon), age = Number(g?.age_s ?? 0);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
    const t = new Date(r.received_at).getTime() - (Number.isFinite(age) && age > 0 ? age : 0) * 1000;
    const gap = Math.abs(t - at);
    if (gap < bestGap) { bestGap = gap; best = { lat, lon, fix_at: new Date(t).toISOString(), source: "report" }; }
  }
  return best;
}

/** Clips still on the puck, from its latest report (puck.aud_q). */
export function clipsQueued(body: unknown): number {
  const q = Number((body as { puck?: { aud_q?: unknown } } | null)?.puck?.aud_q);
  return Number.isInteger(q) && q > 0 ? q : 0;
}

/** <boot label>_<plate>_<yyyy-mm-dd_hhmmss>_<trigger>.wav, local time, safe for any file system. */
export function clipFileName(label: string, plate: string | null, recordedAt: string, trigger: string, tz: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(recordedAt)).map((x) => [x.type, x.value]));
  const safe = (s: string) => s.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "x";
  return `${safe(label)}_${safe(plate || "no-plate")}_${p.year}-${p.month}-${p.day}_${p.hour}${p.minute}${p.second}_${safe(trigger)}.wav`;
}

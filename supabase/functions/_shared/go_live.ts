// Go-live dates, in Eastern time. A property's go_live_date ("YYYY-MM-DD") is
// the first day it is enforced; it starts at 00:00 Eastern that day.
//
// Two gates use this, with different rules for a property that has no date:
//   • Boot texts (cron-sessions-sweep/boot_dispatch.ts): no date = not live.
//     Boot dispatch is new, so nothing that already runs depends on it.
//   • Tow emails (beforeGoLive below): no date = no gate. Tow emails already
//     run at properties that went live before go_live_date existed; reading a
//     missing date as "not live" would quietly stop towing there.

export const GO_LIVE_TZ = "America/New_York";

/** "YYYY-MM-DD" of `now` in Eastern time. */
export function todayET(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: GO_LIVE_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * 00:00 Eastern on `date` ("YYYY-MM-DD") as a UTC ISO string, DST-correct:
 * "2026-12-01" -> "2026-12-01T05:00:00.000Z", "2026-07-01" -> "2026-07-01T04:00:00.000Z".
 * Junk -> null (callers treat that as not live).
 */
export function startOfDayET(date: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date ?? "").slice(0, 10));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // Eastern midnight is 04:00 or 05:00 UTC; US clocks change at 2 AM, so midnight always exists once.
  for (const offsetHours of [4, 5]) {
    const t = new Date(Date.UTC(y, mo - 1, d, offsetHours));
    if (todayET(t) !== `${m[1]}-${m[2]}-${m[3]}`) continue;
    const hour = new Intl.DateTimeFormat("en-US", { timeZone: GO_LIVE_TZ, hour: "2-digit", hourCycle: "h23" }).format(t);
    if (Number(hour) === 0) return t.toISOString();
  }
  return null;
}

/**
 * The tow-email gate: true when something that happened at `atIso` came
 * before the property's go-live (00:00 Eastern on go_live_date), so it must
 * never reach the tow company. No go_live_date: false (no gate, see above).
 * A date or time that cannot be read: true, so the tow email is held back
 * rather than sent on a guess.
 */
export function beforeGoLive(goLiveDate: string | null | undefined, atIso: string | null | undefined): boolean {
  if (goLiveDate === null || goLiveDate === undefined || goLiveDate === "") return false;
  const start = startOfDayET(goLiveDate);
  if (!start) return true;
  const at = new Date(String(atIso ?? "")).getTime();
  if (!Number.isFinite(at)) return true;
  return at < new Date(start).getTime();
}

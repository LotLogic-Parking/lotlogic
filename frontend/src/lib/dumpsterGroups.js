// ── The Dumpster section's pure half (spec 2026-11-25-dumpster-clips) ──
//
// Clips are grouped and labelled by their day in Charlotte (America/New_York),
// never the UTC day: a clip at 11:59:50 PM ET is stored and listed under that
// evening's date, though it is already tomorrow in UTC. The backend stores the
// clip under the same ET date (its storage key), so the two always agree.

const TZ = 'America/New_York';
const ET_KEY = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const ET_TIME = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const ET_WEEKDAY_DAY = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });

export const DUMPSTER_EMPTY = 'No dumpster activity yet. Clips appear here a few minutes after someone is in front of the dumpster camera.';
export const CLIP_FAILED = "Couldn't load this clip. Try again.";

function ms(iso) {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? t : null;
}

/** The calendar day before an ET `YYYY-MM-DD` key, by date arithmetic (a Charlotte day is not always 24 hours). */
function dayBefore(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/**
 * `[{label, clips}]`, newest day first and newest clip first inside a day.
 * Labels: "Today", "Yesterday", else "Mon Nov 24". A clip with no readable
 * `started_at` is left out.
 */
export function groupClipsByEtDay(clips, now = new Date()) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const today = ET_KEY.format(new Date(nowMs));
  const yesterday = dayBefore(today);
  const sorted = (Array.isArray(clips) ? clips : [])
    .map(c => ({ c, t: ms(c?.started_at) }))
    .filter(x => x.t !== null)
    .sort((a, b) => b.t - a.t);
  const groups = [];
  let current = null;
  for (const { c, t } of sorted) {
    const key = ET_KEY.format(new Date(t));
    if (!current || current.key !== key) {
      const label = key === today ? 'Today'
        : key === yesterday ? 'Yesterday'
        : ET_WEEKDAY_DAY.format(new Date(t)).replace(',', '');
      current = { key, label, clips: [] };
      groups.push(current);
    }
    current.clips.push(c);
  }
  return groups.map(({ label, clips: list }) => ({ label, clips: list }));
}

/** "2:14 PM", Charlotte time. */
export function clipTime(iso) {
  const t = ms(iso);
  return t === null ? '' : ET_TIME.format(new Date(t));
}

/** "0:35" (m:ss), or "1:02:05" past an hour. `duration_s` may arrive as a numeric string. */
export function clipDuration(seconds) {
  const n = Number(seconds);
  if (seconds === null || seconds === undefined || seconds === '' || !Number.isFinite(n) || n < 0) return '';
  const total = Math.round(n);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

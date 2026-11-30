// ── Today: the leasing office's home screen, pure half ───────
//
// Spec 2026-11-16 Part 1 ("Today at a glance"): three tiles that say what is
// happening and what needs the office, the registrations to approve, and a
// plate check. Everything here is decided without a DOM;
// `scripts/officeToday.test.mjs` covers it.
//
// Rules the tiles keep (spec "Anti-goals", plan "Review Focus"):
//   * A number that could not be loaded is a dash, never 0.
//   * A property with no camera never claims to count the cars on it: the
//     first tile becomes "Registered vehicles".
//   * "This week" is Monday 00:00 in Charlotte to now (the backend counts it).
//   * The office never sees a fee or an amount: the third tile is a count.
//
// Copy (2026-11-30, office redesign): "parking pass" only, never the old
// two-kind words (CLAUDE.md naming rule). The tiles follow the approved
// mockup: Cars here now, Waiting for you (boot requests and registrations),
// Booted or towed this week, and Cameras where the office's page already
// reads its cameras.

import { fmtETStamp } from './holdTime.js';
import { passSplitLine, seenLabel } from './officeCars.js';
import { isLongTerm, normalizePlate, segmentCounts, segmentOf, unitText, vehicleLine } from './permitsQueue.js';

/** What a tile shows when its number did not load. */
export const DASH = '—';

const ET_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `YYYY-MM-DD`: the calendar day in Charlotte at `nowMs`. */
export function etDateKey(nowMs = Date.now()) {
  return ET_DAY.format(new Date(nowMs));
}

/** `"2027-01-01"` → `"Jan 1, 2027"`. Read as text, so no time zone can move the day. */
export function goLiveLabel(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date ?? ''));
  if (!m) return '';
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

/** True when the property's go-live day is still ahead (in Charlotte). */
export function startsLater(goLiveDate, nowMs = Date.now()) {
  const label = goLiveLabel(goLiveDate);
  return !!label && String(goLiveDate) > etDateKey(nowMs);
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const num = (v) => (Number.isFinite(v) ? v : null);

/**
 * The tiles, in order: on the property (or registered), waiting for the
 * office, booted or towed this week, and the cameras (only when the page has
 * the property's cameras).
 *
 * @param {object} p
 * @param {object|null} p.presence  `GET /apartment/passes/presence`, null while loading or after a failure
 * @param {object|null} [p.counts]  `segmentCounts(rows)` from the approval queue, null until it loads
 * @param {Array|null} [p.permitsRows] queue rows, when the caller holds them instead of counts
 * @param {object|null} p.summary   `GET /apartment/properties/{id}/summary`, null while loading or after a failure
 * @param {boolean} [p.cameras]     the property's `features.cameras`, for the label before presence lands
 * @param {string|null} [p.goLiveDate] the property's own `go_live_date` (`/auth/me`), so "Enforcement starts"
 *                                  still shows when the summary failed
 * @param {number|null} [p.boots]   boot requests waiting for an answer; null when the office has none to show
 *                                  (not loaded, or the route is not there): the tile then counts registrations only
 * @param {Array|null} [p.cameraList] the property's `alpr_cameras` rows the page already reads; no tile without them
 * @param {number} [p.now]
 * @returns {Array<{id: 'onsite'|'waiting'|'enforced'|'cameras', label: string, value: string, sub: string, tone: 'plain'|'attention'|'warn', of?: number}>}
 */
export function todayTiles({ presence, counts = null, permitsRows = null, summary, cameras, goLiveDate = null, boots = null, cameraList = null, now = Date.now() }) {
  const queue = counts || (Array.isArray(permitsRows) ? segmentCounts(permitsRows, '', now) : null);

  const hasCameras = typeof presence?.has_cameras === 'boolean' ? presence.has_cameras : cameras !== false;
  let onsite;
  if (!hasCameras) {
    const n = num(queue?.approved);
    onsite = { id: 'onsite', label: 'Registered vehicles', value: n === null ? DASH : String(n), sub: n === null ? '' : 'with an approved parking pass', tone: 'plain' };
  } else if (!presence) {
    onsite = { id: 'onsite', label: 'Cars here now', value: DASH, sub: '', tone: 'plain' };
  } else {
    const rows = Array.isArray(presence.on_property) ? presence.on_property.filter(r => r && typeof r === 'object') : [];
    onsite = { id: 'onsite', label: 'Cars here now', value: String(rows.length), sub: passSplitLine(rows, now), tone: 'plain' };
  }

  const regs = num(queue?.pending) ?? num(summary?.pending_registration_count);
  const bootN = Number.isInteger(boots) && boots >= 0 ? boots : 0;
  const total = regs === null ? (bootN > 0 ? bootN : null) : regs + bootN;
  const parts = [];
  if (bootN > 0) parts.push(plural(bootN, 'boot request', 'boot requests'));
  if (regs > 0) parts.push(plural(regs, 'registration', 'registrations'));
  const waiting = {
    id: 'waiting', label: 'Waiting for you', value: total === null ? DASH : String(total),
    sub: total === null ? '' : total === 0 ? 'nothing to answer' : parts.join(' · '),
    tone: total > 0 ? 'attention' : 'plain',
  };

  const tows = num(summary?.tows_this_week);
  const bootsDone = num(summary?.boots_this_week);
  const known = summary && tows !== null && bootsDone !== null;
  const goLive = summary?.go_live_date ?? goLiveDate;
  const enforced = {
    id: 'enforced', label: 'Booted or towed this week', value: known ? String(tows + bootsDone) : DASH,
    sub: startsLater(goLive, now) ? `Enforcement starts ${goLiveLabel(goLive)}` : !summary ? '' : 'Since Monday 12:00 AM',
    tone: 'plain',
  };

  const tiles = [onsite, waiting, enforced];
  const cams = hasCameras ? cameraTile(cameraList, now) : null;
  if (cams) tiles.push(cams);
  return tiles;
}

/** A camera that has not posted for this long is "not reporting" (the admin list's "Stale"). */
export const CAMERA_QUIET_MINUTES = 60;

/**
 * The cameras tile, from the `alpr_cameras` rows the property page already
 * reads: `last_seen_at` is stamped by camera-snapshot on every accepted post,
 * empty-pavement frames included. Disabled cameras are not counted. Null with
 * no active camera (or no list), so the tile is left out rather than guessed.
 */
export function cameraTile(cameraList, now = Date.now()) {
  const list = (Array.isArray(cameraList) ? cameraList : []).filter(c => c && typeof c === 'object' && c.active !== false);
  if (list.length === 0) return null;
  const quiet = list.filter(c => {
    const t = Date.parse(c.last_seen_at ?? '');
    return !Number.isFinite(t) || now - t > CAMERA_QUIET_MINUTES * 60000;
  });
  const up = list.length - quiet.length;
  let sub = 'All reporting';
  if (quiet.length === 1) {
    const c = quiet[0];
    const name = String(c.name ?? '').trim() || 'One camera';
    const t = Date.parse(c.last_seen_at ?? '');
    sub = Number.isFinite(t) ? `${name} not reporting since ${seenLabel(t, now)}` : `${name} has not reported yet`;
  } else if (quiet.length > 1) {
    sub = `${quiet.length} cameras not reporting`;
  }
  return { id: 'cameras', label: 'Cameras', value: String(up), of: list.length, sub, tone: quiet.length ? 'warn' : 'plain' };
}

// ── Check a plate ─────────────────────────────────────────────

const samePlate = (q, ...plates) => plates.some(p => p && normalizePlate(p) === q);

/**
 * The property's own answer for one plate, from what the office already has:
 * the approval queue's rows, the open hold requests and the cars the camera
 * sees now.
 *
 * Order: an approved long-term pass, a live short-term pass, an active hold,
 * a registration waiting for approval, else not registered.
 *
 * @returns {{verdict: 'resident'|'visitor'|'pending'|'hold'|'not_registered', row: object|null, hold: object|null, here: object|null}|null}
 *   null when the plate is empty.
 */
export function findPlate(plate, { permitsRows = [], onProperty = [], holds = [], now = Date.now() } = {}) {
  const q = normalizePlate(plate);
  if (!q) return null;
  const mine = (permitsRows || []).filter(r => samePlate(q, r?.plate_text, r?.back_plate));
  const here = (onProperty || []).find(r => samePlate(q, r?.plate)) || null;
  const hold = (holds || []).find(r => r?.kind === 'hold' && r?.status === 'active' && samePlate(q, r?.plate, r?.plate_text)) || null;
  const approved = mine.filter(r => segmentOf(r, now) === 'approved');
  const res = approved.find(isLongTerm);
  if (res) return { verdict: 'resident', row: res, hold, here };
  const vis = approved.find(r => !isLongTerm(r));
  if (vis) return { verdict: 'visitor', row: vis, hold, here };
  if (hold) return { verdict: 'hold', row: null, hold, here };
  const waiting = mine.find(r => segmentOf(r, now) === 'pending');
  if (waiting) return { verdict: 'pending', row: waiting, hold, here };
  return { verdict: 'not_registered', row: null, hold: null, here };
}

/**
 * The one result line: a word (the tag), its tone and the detail beside it.
 * Every verdict has a word; red only for the one the office may act on.
 */
export function plateVerdict(found, propertyName = '') {
  if (!found) return null;
  const { verdict, row, hold, here } = found;
  const unit = row ? unitText(row) : '';
  const car = row ? vehicleLine(row) : '';
  const join = (...parts) => parts.filter(Boolean).join(' · ');
  const onNow = here ? 'On the property now' : '';
  switch (verdict) {
    case 'resident':
      // "Registered" already says it is a long-term parking pass.
      return { tone: 'green', word: 'Registered', detail: join(unit && `Unit ${unit}`, car, onNow) };
    case 'visitor': {
      // A short-term parking pass: "Parking pass", with the unit and its end.
      const until = row?.valid_until ? fmtETStamp(row.valid_until) : '';
      return { tone: 'green', word: 'Parking pass', detail: join(unit && `Unit ${unit}`, until && `until ${until}`, onNow) };
    }
    case 'hold': {
      const until = hold?.expires_at ? fmtETStamp(hold.expires_at) : '';
      return { tone: 'info', word: 'On hold', detail: join(hold?.ref && `Hold ${hold.ref}`, until && `until ${until}`, onNow) };
    }
    case 'pending':
      return { tone: 'info', word: 'Waiting for approval', detail: join(unit && `Unit ${unit}`, car, 'approve or deny it above', onNow) };
    default:
      return { tone: 'red', word: 'Not registered', detail: join(`No parking pass at ${propertyName || 'this property'}.`, onNow) };
  }
}

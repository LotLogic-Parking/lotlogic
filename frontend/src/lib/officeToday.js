// ── Today: the leasing office's home screen, pure half ───────
//
// The go-live words and the plate check that Today and the other office
// screens share. Everything here is decided without a DOM;
// `scripts/officeToday.test.mjs` covers it. Today's day timeline itself is
// lib/dayTimeline.js (spec 2026-12-02); the old tiles were removed with it.
//
// Copy: "parking pass" only, never the old two-kind words (CLAUDE.md naming
// rule). The office never sees a fee or an amount.

import { fmtETStamp } from './holdTime.js';
import { isLongTerm, normalizePlate, segmentOf, unitText, vehicleLine } from './permitsQueue.js';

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

// ── The cars on the property, as the office sees them (2026-11-30) ──
//
// The office dashboard redesign (Gabe, 2026-11-29: "the dashboard looks
// good"): Today's photo-card grid and the Vehicles screen sort every car the
// camera sees now into what it needs from the office. Pure: the presence
// payload in (`GET /apartment/passes/presence` `on_property` rows), words and
// groups out. `scripts/officeCars.test.mjs` covers it.
//
// Four kinds, in the order the office acts on them:
//   none  No parking pass   — no pass, a pass that ended with the car still
//                             here, or our boot team already sent
//   soon  Pass ends soon    — a short-term pass with 2 hours or less left
//   wait  Waiting for you   — a registration the office has not answered
//   pass  Parking pass      — covered
// A car with no pass inside its 15-minute window to register is "none" too
// (the card says how many minutes it has left): the office sees it the moment
// it arrives, as Passes always did.
//
// Copy rule (CLAUDE.md): only "parking pass"; no fees.

import { fmtETClock } from './holdTime.js';
import { matchesSearch, spanPhrase } from './presence.js';
import { isDispatched, registerMinutesLeft } from './passes.js';

/** A short-term pass with this many minutes or fewer left "ends soon" (the mockup's "within 2 hours"). */
export const ENDS_SOON_MINUTES = 120;

export const CAR_KINDS = Object.freeze(['none', 'soon', 'wait', 'pass']);

export const CAR_STATUS = Object.freeze({
  none: { key: 'none', text: 'No parking pass', tone: 'red' },
  soon: { key: 'soon', text: 'Pass ends soon', tone: 'amber' },
  wait: { key: 'wait', text: 'Waiting for you', tone: 'info' },
  pass: { key: 'pass', text: 'Parking pass', tone: 'green' },
});

/** The filter chips' short words, and the Vehicles group titles. */
export const FILTER_LABELS = Object.freeze({ all: 'All', none: 'No pass', soon: 'Pass ends soon', wait: 'Waiting for you', pass: 'Parking pass' });
export const GROUP_TITLES = Object.freeze({
  none: 'No parking pass',
  soon: `Pass ends within ${ENDS_SOON_MINUTES / 60} hours`,
  wait: 'Waiting for you',
  pass: 'Parking pass',
});

/**
 * Who reads the words. 'office' (the default) is the leasing office: a car
 * waiting on a registration is "Waiting for you". 'lotlogic' is LotLogic's own
 * Today / Vehicles (a platform admin, `pageModeFor` 'lotlogic'): the office
 * answers registrations and boot requests, so those say "Waiting for approval"
 * and "waiting on the office". Only the waiting words differ.
 */
const LOTLOGIC_WORDS = Object.freeze({ wait: 'Waiting for approval', boot: 'boot request waiting on the office', registration: 'waiting for approval' });
const forLotLogic = (audience) => audience === 'lotlogic';

const str = (v) => String(v ?? '').trim();
const passOf = (row) => (row?.pass && typeof row.pass === 'object' ? row.pass : null);

/** Minutes left on a short-term pass: ticking from `until` when given, else the server's count; null when unknown. */
export function passMinutesLeft(pass, now = Date.now()) {
  if (!pass || pass.kind === 'long_term') return null;
  const until = Date.parse(pass.until ?? pass.valid_until ?? '');
  if (Number.isFinite(until)) return Math.floor((until - now) / 60000);
  return Number.isFinite(pass.minutes_left) ? pass.minutes_left : null;
}

/** Which of the four kinds a car is. */
export function carKind(row, now = Date.now()) {
  if (isDispatched(row)) return 'none';
  const pass = passOf(row);
  if (!pass) return 'none';
  if (pass.status === 'pending') return 'wait';
  if (['expired', 'rejected', 'void', 'cancelled', 'revoked', 'towed'].includes(pass.status)) return 'none';
  if (pass.kind === 'long_term') return 'pass';
  const left = passMinutesLeft(pass, now);
  if (left === null) return 'pass';
  if (left <= 0) return 'none';
  if (left <= ENDS_SOON_MINUTES) return 'soon';
  return 'pass';
}

export function carStatus(row, now = Date.now(), { audience = 'office' } = {}) {
  const status = CAR_STATUS[carKind(row, now)];
  return forLotLogic(audience) && status.key === 'wait' ? { ...status, text: LOTLOGIC_WORDS.wait } : status;
}

/** A Vehicles group's title ("Waiting for you" for the office, "Waiting for approval" for LotLogic). */
export function groupTitle(kind, { audience = 'office' } = {}) {
  return forLotLogic(audience) && kind === 'wait' ? LOTLOGIC_WORDS.wait : GROUP_TITLES[kind];
}

/** "2:58 PM" today, "Yesterday", else "Mon Nov 23": the day the camera saw the car come in. */
export function seenLabel(iso, now = Date.now()) {
  const t = typeof iso === 'number' ? iso : Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return '';
  const day = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  const today = day(now);
  if (day(t) === today) return fmtETClock(t);
  if (day(t) === day(now - 86400000)) return 'Yesterday';
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(t)).replace(',', '');
}

/** "2:58 PM" today, "Yesterday 2:58 PM", else "Wed Nov 25, 2:58 PM". */
function stamp(iso, now) {
  const t = typeof iso === 'number' ? iso : Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return '';
  const dayPart = seenLabel(t, now);
  const clock = fmtETClock(t);
  if (dayPart === clock) return clock;
  return dayPart === 'Yesterday' ? `Yesterday ${clock}` : `${dayPart}, ${clock}`;
}

/**
 * The card's time line (Gabe, 2026-11-30: "just put when they came in and if
 * there is a record of them leaving put that after it but if there isnt dont
 * put anything there"): "Came in 2:58 PM", then " · Left 4:10 PM" only when
 * the row carries an `exited_at`. Never how long a car has been here: a missed
 * exit read would show as a car "here 3 days". Empty when the entry time is
 * unknown.
 */
export function timeLabel(row, now = Date.now()) {
  const inAt = stamp(row?.entered_at, now);
  if (!inAt) return '';
  const outAt = stamp(row?.exited_at, now);
  return outAt ? `Came in ${inAt} · Left ${outAt}` : `Came in ${inAt}`;
}

const unitPart = (row) => {
  const unit = str(passOf(row)?.unit);
  return unit ? `Unit ${unit}` : '';
};

const passEnd = (pass, now) => {
  const until = Date.parse(pass?.until ?? pass?.valid_until ?? '');
  if (Number.isFinite(until)) return fmtETClock(until);
  const left = passMinutesLeft(pass, now);
  return left === null ? '' : fmtETClock(now + left * 60000);
};

/**
 * The card's one line under the plate. `bootRequest` is the open boot request
 * for this plate, when the office has one waiting.
 */
export function carLine(row, now = Date.now(), { bootRequest = null, audience = 'office' } = {}) {
  const lotlogic = forLotLogic(audience);
  const kind = carKind(row, now);
  const pass = passOf(row);
  const join = (...parts) => {
    const out = parts.filter(Boolean).join(' · ');
    return out ? out[0].toUpperCase() + out.slice(1) : '';
  };
  if (kind === 'none') {
    let why;
    if (bootRequest) why = lotlogic ? LOTLOGIC_WORDS.boot : 'boot request waiting for you';
    else if (isDispatched(row)) why = 'our boot team was sent';
    else if (!pass && registerMinutesLeft(row) > 0) why = `${registerMinutesLeft(row)} m to register`;
    else if (pass) why = 'parking pass ended';
    else why = 'no parking pass on file';
    return join(why);
  }
  if (kind === 'soon') return join(`Pass ends ${passEnd(pass, now)}`, unitPart(row));
  if (kind === 'wait') return join(unitPart(row), lotlogic ? LOTLOGIC_WORDS.registration : 'registration waiting for you');
  if (pass?.kind !== 'long_term') {
    const end = passEnd(pass, now);
    return join(unitPart(row), end ? `pass ends ${end}` : 'parking pass');
  }
  return join(unitPart(row), 'parking pass');
}

const longestHere = (a, b) => (Number(b?.minutes_here) || 0) - (Number(a?.minutes_here) || 0);
const newestFirst = (a, b) => (Number(a?.minutes_here) || 0) - (Number(b?.minutes_here) || 0);

/**
 * The cars by kind, each list in the order the office reads it: no pass
 * longest here first, ends-soon soonest first, the rest newest arrival first.
 */
export function groupCars(rows, now = Date.now()) {
  const groups = { none: [], soon: [], wait: [], pass: [] };
  for (const r of Array.isArray(rows) ? rows : []) {
    if (r && typeof r === 'object') groups[carKind(r, now)].push(r);
  }
  groups.none.sort(longestHere);
  groups.soon.sort((a, b) => (passMinutesLeft(a.pass, now) ?? 0) - (passMinutesLeft(b.pass, now) ?? 0));
  groups.wait.sort(newestFirst);
  groups.pass.sort(newestFirst);
  return groups;
}

/** Every car in action order (the grid on Today). */
export function orderedCars(rows, now = Date.now()) {
  const g = groupCars(rows, now);
  return CAR_KINDS.flatMap(k => g[k]);
}

/** `{all, none, soon, wait, pass}` counts. */
export function carCounts(rows, now = Date.now()) {
  const g = groupCars(rows, now);
  return { all: CAR_KINDS.reduce((n, k) => n + g[k].length, 0), none: g.none.length, soon: g.soon.length, wait: g.wait.length, pass: g.pass.length };
}

/**
 * The filter chips: All, No pass, Pass ends soon, Waiting for you (only when
 * there is one), Parking pass.
 */
export function filterChips(counts, { audience = 'office' } = {}) {
  const c = counts || { all: 0, none: 0, soon: 0, wait: 0, pass: 0 };
  return ['all', 'none', 'soon', 'wait', 'pass']
    .filter(k => k !== 'wait' || c.wait > 0)
    .map(k => ({ key: k, label: k === 'wait' && forLotLogic(audience) ? LOTLOGIC_WORDS.wait : FILTER_LABELS[k], count: c[k] ?? 0 }));
}

/** The search: plate, unit or name (presence.js `matchesSearch`), or the car ("white Honda"). */
export function matchesCar(row, q) {
  if (matchesSearch(row, q)) return true;
  const needle = str(q).toLowerCase();
  const car = str(row?.vehicle ?? row?.pass?.vehicle).toLowerCase();
  return !!needle && !!car && car.includes(needle);
}

/** The cars a filter chip and the search keep, in action order. */
export function filterCars(rows, { filter = 'all', q = '' } = {}, now = Date.now()) {
  return orderedCars(rows, now).filter(r => (filter === 'all' || carKind(r, now) === filter) && matchesCar(r, q));
}

/** "20 with a parking pass · 3 without": covered (pass or ends soon) against everything else. */
export function passSplitLine(rows, now = Date.now()) {
  const c = carCounts(rows, now);
  const covered = c.pass + c.soon;
  return `${covered} with a parking pass · ${c.all - covered} without`;
}

/**
 * One photo in the viewer's list, for a car: its entry photo, captioned with
 * the camera and the time. Null when the car has no photo.
 */
export function carPhoto(row, now = Date.now(), { audience = 'office' } = {}) {
  const url = str(row?.entry_photo_url);
  if (!url) return null;
  return {
    key: `car:${row?.session_id ?? ''}:${row?.plate ?? ''}`,
    url,
    plate: str(row?.plate),
    at: row?.entered_at ?? null,
    status: carStatus(row, now, { audience }),
  };
}

/** Every car's photo, in the order given (cars without a photo are skipped). */
export function carPhotos(rows, now = Date.now(), opts = {}) {
  return (Array.isArray(rows) ? rows : []).map(r => carPhoto(r, now, opts)).filter(Boolean);
}

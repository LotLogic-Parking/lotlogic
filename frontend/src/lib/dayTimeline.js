// ── Today: the day's cars on a ribbon and in periods (spec 2026-12-02 §3) ──
//
// The leasing office's Today (R5, approved): a ribbon of the day's 24 hours
// with the visitors as pins and the residents as small grey dots, then the
// day in periods (Yesterday, Overnight, Morning, Afternoon, Evening), visitors
// first as cards and residents folded into one quiet line per period.
// Pure: the presence payload in, lists and words out. `scripts/dayTimeline.test.mjs`.
//
// The day's cars are the cars here now (`on_property`) and the cars that left
// in the last 24 hours (`recent_exits`): everyone who came in today, plus
// cars still here from before midnight. GAP (spec §3.1): `recent_exits` holds
// at most 20 cars. When a payload carries 20, cars that left may be missing,
// so every number that counts cars that left ("9 left", "18 here at 3 PM")
// is hidden rather than shown too low (`capHit`). Cars here now are exact.

import { matchesCar } from './officeCars.js';
import { countWord, toCar, words } from './carIdentity.js';
import { fmtETClock } from './holdTime.js';
import {
  PERIODS, YESTERDAY, addDays, clockMinutes, etMinutes, etYmd, hourLabel, longDay, msAtClock, periodOf, untilText,
} from './dayParts.js';

/** `GET /apartment/passes/presence` returns at most this many cars that left. */
export const EXITS_CAP = 20;

const list = (v) => (Array.isArray(v) ? v : []);

/** True when `recent_exits` may have been cut off, so counts of cars that left are not shown. */
export function capHit(presence) {
  return list(presence?.recent_exits).length >= EXITS_CAP;
}

/**
 * How many cars are here now: the payload's own total (`counts.on_property`),
 * which the backend counts before it cuts `on_property` to 200 rows, else the
 * length of the list. null without a payload.
 */
export function hereTotal(presence) {
  if (!presence || typeof presence !== 'object') return null;
  const n = presence?.counts?.on_property;
  if (Number.isInteger(n) && n >= 0) return Math.max(n, list(presence.on_property).length);
  return Array.isArray(presence.on_property) ? presence.on_property.length : null;
}

/** True when `on_property` holds fewer cars than are here (the backend's 200-row cap). */
export function hereCapHit(presence) {
  const n = hereTotal(presence);
  return n !== null && list(presence?.on_property).length < n;
}

/**
 * The name of the group of cars still here from before today: "Yesterday"
 * when every one came in yesterday, else "Earlier" (a car here for days, a
 * missed exit read being the usual cause).
 */
export function earlierName(cars, now = Date.now()) {
  const yesterday = addDays(etYmd(now), -1);
  return list(cars).some(c => c.enteredMin < 0 && etYmd(c.enteredAt) < yesterday) ? 'Earlier' : 'Yesterday';
}

/** The oldest arrival among the cars here from before today, or null. */
function oldestEarlier(cars) {
  let t = null;
  for (const c of list(cars)) if (c.enteredMin < 0 && (t === null || c.enteredAt < t)) t = c.enteredAt;
  return t;
}

/** Every car in the payload (here now, then the ones that left), as toCar() cars, oldest arrival first. */
export function allCars(presence, now = Date.now(), { audience = 'office' } = {}) {
  const seen = new Set();
  const out = [];
  const add = (row, here) => {
    if (!row || typeof row !== 'object') return;
    const car = toCar(row, now, { here, audience });
    if (car.enteredAt === null || seen.has(car.key)) return;
    seen.add(car.key);
    out.push(car);
  };
  for (const r of list(presence?.on_property)) add(r, true);
  for (const r of list(presence?.recent_exits)) add(r, false);
  return out.sort((a, b) => a.enteredAt - b.enteredAt);
}

/** The day's cars: came in today, or still here from before midnight. */
export function dayCars(presence, now = Date.now(), opts = {}) {
  return allCars(presence, now, opts).filter(c => c.enteredMin >= 0 || c.here);
}

/** The filter chip a car answers to. 'visitors': every visitor; 'none': a visitor here with no parking pass; 'all'. */
export function fitsFilter(car, filter) {
  if (filter === 'none') return car.kind === 'nopass' && car.here;
  if (filter === 'visitors') return !car.resident;
  return true;
}

/** The search over plate, unit, name and car (officeCars `matchesCar`). */
export function fitsQuery(car, q) {
  return !String(q ?? '').trim() || matchesCar(car.row, q);
}

/** How many cars were on the property at an instant: came in by then and had not left. */
export function hereAt(cars, atMs) {
  return list(cars).filter(c => c.enteredAt <= atMs && (c.here || (c.leftAt !== null && c.leftAt > atMs))).length;
}

/**
 * The periods to show, oldest first: Yesterday when a car from before
 * midnight is still here, then every part of the day that has begun.
 * Each: `{period, cars, visitors, residents, current}`.
 */
export function periodGroups(cars, nowMin, now = null) {
  const groups = [];
  const yes = list(cars).filter(c => c.enteredMin < 0);
  if (yes.length) {
    const name = now === null ? 'Yesterday' : earlierName(yes, now);
    groups.push({ period: name === 'Yesterday' ? YESTERDAY : { ...YESTERDAY, name, when: 'before today' }, cars: yes });
  }
  for (const p of PERIODS) {
    if (p.from > nowMin) break;
    groups.push({ period: p, cars: list(cars).filter(c => c.enteredMin >= p.from && c.enteredMin < p.to) });
  }
  const nowKey = periodOf(nowMin)?.key;
  return groups.map(g => ({
    ...g,
    visitors: g.cars.filter(c => !c.resident),
    residents: g.cars.filter(c => c.resident),
    current: g.period.key === nowKey,
  }));
}

/** The hours on the ribbon, 0..23: `{h, label, visitors, residents, later, isNow}`. */
export function ribbonHours(cars, nowMin) {
  const nowH = Math.floor(nowMin / 60);
  const out = [];
  for (let h = 0; h < 24; h++) {
    const inH = list(cars).filter(c => c.enteredMin >= 0 && Math.floor(c.enteredMin / 60) === h);
    out.push({
      h,
      label: hourLabel(h),
      period: periodOf(h * 60),
      visitors: inH.filter(c => !c.resident),
      residents: inH.filter(c => c.resident),
      later: h > nowH,
      isNow: h === nowH,
    });
  }
  return out;
}

/** "3 visitors have no parking pass." / "Every visitor has a parking pass." / "No visitors on the property." */
export function headline(cars) {
  const W = words();
  const here = list(cars).filter(c => c.here && !c.resident);
  if (here.length === 0) return `No ${W.lows} on the property.`;
  const n = here.filter(c => c.kind === 'nopass').length;
  if (n === 0) return `Every ${W.low} has a parking pass.`;
  return n === 1 ? `1 ${W.low} has no parking pass.` : `${n} ${W.lows} have no parking pass.`;
}

/**
 * The line under the headline, visitors first: `{lead: "6 visitors came in",
 * tail: "35 residents"}`. When `capped` (cars that left may be missing) it
 * counts the cars here now instead: `{lead: "4 visitors here now", tail: "20 residents"}`.
 */
export function countsLine(cars, { capped = false } = {}) {
  const W = words();
  if (capped) {
    const here = list(cars).filter(c => c.here);
    const v = here.filter(c => !c.resident).length;
    return { lead: countWord(v, `${W.low} here now`, `${W.lows} here now`), tail: countWord(here.length - v, 'resident', 'residents') };
  }
  const today = list(cars).filter(c => c.enteredMin >= 0);
  const v = today.filter(c => !c.resident).length;
  const r = today.filter(c => c.resident).length;
  return { lead: countWord(v, `${W.low} came in`, `${W.lows} came in`), tail: countWord(r, 'resident', 'residents') };
}

/** The three chips: "Visitors 7", "No parking pass 3", "Everyone" (`everyoneCount` adds the number, as On Property does). */
export function chips(cars, { everyoneCount = false } = {}) {
  const W = words();
  const v = list(cars).filter(c => !c.resident).length;
  const n = list(cars).filter(c => fitsFilter(c, 'none')).length;
  return [
    { key: 'visitors', label: `${W.many} ${v}` },
    { key: 'none', label: `No parking pass ${n}` },
    { key: 'all', label: everyoneCount ? `Everyone ${list(cars).length}` : 'Everyone' },
  ];
}

/**
 * "6 visitors came in · 12 residents" for a period's heading; Yesterday: "2
 * visitors still here". When `capped`, cars that left may be missing, so the
 * period counts only the cars still here: "2 visitors still here".
 */
export function periodCounts(group, { capped = false } = {}) {
  const W = words();
  const nv = group.visitors.length;
  const nr = group.residents.length;
  const none = `No ${W.lows}`;
  if (group.period.key === 'yesterday') return { lead: `${nv === 0 ? none : countWord(nv, W.low, W.lows)} still here`, tail: '' };
  if (capped) {
    const hv = group.visitors.filter(c => c.here).length;
    const hr = group.residents.filter(c => c.here).length;
    return {
      lead: `${hv === 0 ? none : countWord(hv, W.low, W.lows)} still here`,
      tail: hr > 0 ? `${countWord(hr, 'resident', 'residents')} still here` : '',
    };
  }
  return {
    lead: `${nv === 0 ? none : countWord(nv, W.low, W.lows)} came in`,
    tail: nr > 0 ? countWord(nr, 'resident', 'residents') : '',
  };
}

/** The folded residents line: "12 residents came in · 9 left" ("· 9 left" hidden when `capped`). */
export function residentsLine(group, { capped = false, q = '' } = {}) {
  const shown = group.residents.filter(c => fitsQuery(c, q));
  if (String(q).trim()) return countWord(shown.length, 'resident matches', 'residents match');
  const n = group.residents.length;
  if (group.period.key === 'yesterday') return `${countWord(n, 'resident', 'residents')} still here`;
  if (capped) return `${countWord(group.residents.filter(c => c.here).length, 'resident', 'residents')} still here`;
  const left = group.residents.filter(c => !c.here).length;
  return `${countWord(n, 'resident came in', 'residents came in')}${!capped && left > 0 ? ` · ${left} left` : ''}`;
}

/** "No visitors came in this morning." and the like ("No visitors still here came in …" when `capped`). */
export function emptyPeriodLine(group, { q = '', capped = false } = {}) {
  const W = words();
  if (String(q).trim()) return `No ${W.lows} match here.`;
  if (group.period.key === 'yesterday') return `No ${W.lows} from ${group.period.when} are still here.`;
  if (capped) return `No ${W.lows} still here came in ${group.period.when}.`;
  return `No ${W.lows} came in ${group.period.when}.`;
}

/**
 * The cars in the order Previous / Next walk them: per period, its visitors
 * that match (or the picked car), then its residents when that period's line
 * is open. `open(key)` says whether a period's residents are shown.
 */
export function flatOrder(groups, { filter = 'visitors', q = '', open = () => false, pickedKey = null } = {}) {
  const out = [];
  for (const g of list(groups)) {
    for (const c of g.visitors) if (fitsQuery(c, q) && (fitsFilter(c, filter) || c.key === pickedKey)) out.push(c);
    if (open(g.period.key)) for (const c of g.residents) if (fitsQuery(c, q)) out.push(c);
  }
  return out;
}

/**
 * "Still to come tonight: at 9:12 PM the parking pass for MEX9047 ends."
 * The soonest short-term pass among cars here that ends later today; null when none.
 */
export function stillToCome(cars, now = Date.now()) {
  const today = etYmd(now);
  let best = null;
  for (const c of list(cars)) {
    const p = c.row?.pass;
    if (!c.here || c.resident || !p || p.kind === 'long_term' || p.status === 'pending') continue;
    const t = Date.parse(p.until ?? p.valid_until ?? '');
    if (!Number.isFinite(t) || t <= now || etYmd(t) !== today) continue;
    if (!best || t < best.at) best = { at: t, plate: c.plate };
  }
  if (!best) return null;
  return { ...best, text: `Still to come ${laterWord(best.at, now)}: at ${untilText(best.at, now)} the parking pass for ${best.plate} ends.` };
}

/** "tonight" when the time falls in the Evening, else "today". */
export function laterWord(at, now = Date.now()) {
  return periodOf(etMinutes(at, now))?.key === 'evening' ? 'tonight' : 'today';
}

const between = (cars, from, to) => list(cars).filter(c => c.enteredMin >= from && c.enteredMin < to);

/**
 * The readout under the ribbon. `scope`: `{hour: h}`, `{period: key}`
 * (including 'yesterday'), or null for the part of the day it is now.
 * `{title, sub, lines, empty, emptyText, resText, caret}`; `caret` is where its
 * pointer sits along the 24 hours, 0..1 (null: over the Last night stub).
 * "N here at …" is left out (`sub` '') when `capped`.
 */
export function readout(scope, { cars, all, now = Date.now(), capped = false }) {
  const W = words();
  const nowMin = clockMinutes(now);
  const nowH = Math.floor(nowMin / 60);
  const hereNow = list(all).filter(c => c.here).length;
  // Capped: cars that left may be missing, so the readout lists only the
  // cars still here and never says how many came in.
  const mk = (title, sub, vis0, nres, caret, later = false) => {
    const vis = capped ? list(vis0).filter(c => c.here) : list(vis0);
    return {
      title,
      sub,
      lines: later ? [] : vis.filter(c => !c.resident),
      empty: !later && vis.filter(c => !c.resident).length === 0,
      emptyText: capped ? `No ${W.lows} still here came in.` : `No ${W.lows} came in.`,
      resText: !later && !capped && nres > 0 ? countWord(nres, 'resident came in', 'residents came in') : '',
      caret,
    };
  };
  const hereLine = (endMin) => (capped ? '' : `${hereAt(all, msAtClock(now, endMin))} here at ${endMin >= 1440 ? 'midnight' : hourLabel(endMin / 60)}`);

  if (scope && scope.period === 'yesterday') {
    const vis = list(cars).filter(c => c.enteredMin < 0 && !c.resident);
    const name = earlierName(cars, now);
    const oldest = oldestEarlier(cars);
    const day = name === 'Yesterday' || oldest === null
      ? longDay(Date.parse(`${addDays(etYmd(now), -1)}T12:00:00Z`))
      : `since ${longDay(Date.parse(`${etYmd(oldest)}T12:00:00Z`))}`;
    return mk(`${name} · ${day}`, countWord(vis.length, `${W.low} still here`, `${W.lows} still here`), vis, 0, null);
  }
  if (scope && Number.isInteger(scope.hour)) {
    const h = scope.hour;
    const p = periodOf(h * 60);
    const inH = between(cars, h * 60, h * 60 + 60);
    const nres = inH.filter(c => c.resident).length;
    if (h > nowH) return mk(`${p.name} · ${hourLabel(h)} to ${hourLabel(h + 1)}`, `Later today. It is ${fmtETClock(now)} now.`, [], 0, (h + 0.5) / 24, true);
    if (h === nowH) return mk(`${p.name} · ${hourLabel(h)} to now`, `${hereNow} here now`, inH, nres, (h + 0.5) / 24);
    return mk(`${p.name} · ${hourLabel(h)} to ${hourLabel(h + 1)}`, hereLine(h * 60 + 60), inH, nres, (h + 0.5) / 24);
  }
  const p = (scope && PERIODS.find(x => x.key === scope.period)) || periodOf(nowMin);
  const isNowP = nowMin >= p.from && nowMin < p.to;
  const inP = between(cars, p.from, p.to);
  const nres = inP.filter(c => c.resident).length;
  const end = isNowP ? nowMin : p.to;
  return mk(
    `${p.name} · ${hourLabel(p.from / 60)} to ${isNowP ? 'now' : hourLabel(p.to / 60)}`,
    isNowP ? `${hereNow} here now` : hereLine(p.to),
    inP, nres, ((p.from + end) / 2) / 1440,
  );
}

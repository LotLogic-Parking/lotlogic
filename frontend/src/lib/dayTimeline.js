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
  PERIODS, YESTERDAY, addDays, clockMinutes, etYmd, hourLabel, longDay, msAtClock, periodOf, untilText,
} from './dayParts.js';

/** `GET /apartment/passes/presence` returns at most this many cars that left. */
export const EXITS_CAP = 20;

const list = (v) => (Array.isArray(v) ? v : []);

/** True when `recent_exits` may have been cut off, so counts of cars that left are not shown. */
export function capHit(presence) {
  return list(presence?.recent_exits).length >= EXITS_CAP;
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
export function periodGroups(cars, nowMin) {
  const groups = [];
  const yes = list(cars).filter(c => c.enteredMin < 0);
  if (yes.length) groups.push({ period: YESTERDAY, cars: yes });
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

/** "3 visitors have no parking pass." / "Every visitor has a parking pass." */
export function headline(cars) {
  const W = words();
  const n = list(cars).filter(c => c.here && c.kind === 'nopass').length;
  if (n === 0) return `Every ${W.low} has a parking pass.`;
  return n === 1 ? `1 ${W.low} has no parking pass.` : `${n} ${W.lows} have no parking pass.`;
}

/** The line under the headline, visitors first: `{lead: "6 visitors came in", tail: "35 residents"}`. */
export function countsLine(cars) {
  const W = words();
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

/** "6 visitors came in · 12 residents" for a period's heading; Yesterday: "2 visitors still here". */
export function periodCounts(group) {
  const W = words();
  const nv = group.visitors.length;
  const nr = group.residents.length;
  const none = `No ${W.lows}`;
  if (group.period.key === 'yesterday') return { lead: `${nv === 0 ? none : countWord(nv, W.low, W.lows)} still here`, tail: '' };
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
  const left = group.residents.filter(c => !c.here).length;
  return `${countWord(n, 'resident came in', 'residents came in')}${!capped && left > 0 ? ` · ${left} left` : ''}`;
}

/** "No visitors came in this morning." and the like. */
export function emptyPeriodLine(group, { q = '' } = {}) {
  const W = words();
  if (String(q).trim()) return `No ${W.lows} match here.`;
  if (group.period.key === 'yesterday') return `No ${W.lows} from yesterday are still here.`;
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
  return { ...best, text: `Still to come tonight: at ${untilText(best.at, now)} the parking pass for ${best.plate} ends.` };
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
  const mk = (title, sub, vis, nres, caret, later = false) => ({
    title,
    sub,
    lines: later ? [] : vis.filter(c => !c.resident),
    empty: !later && vis.filter(c => !c.resident).length === 0,
    emptyText: `No ${W.lows} came in.`,
    resText: !later && nres > 0 ? countWord(nres, 'resident came in', 'residents came in') : '',
    caret,
  });
  const hereLine = (endMin) => (capped ? '' : `${hereAt(all, msAtClock(now, endMin))} here at ${endMin >= 1440 ? 'midnight' : hourLabel(endMin / 60)}`);

  if (scope && scope.period === 'yesterday') {
    const vis = list(cars).filter(c => c.enteredMin < 0 && !c.resident);
    return mk(`Yesterday · ${longDay(Date.parse(`${addDays(etYmd(now), -1)}T12:00:00Z`))}`, countWord(vis.length, `${W.low} still here`, `${W.lows} still here`), vis, 0, null);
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

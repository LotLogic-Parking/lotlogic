// ── On Property: who is here now, on one shared clock (spec 2026-12-02 §5) ──
//
// Replaces Vehicles (owner R5: "I like 03 because it shows their time, and I
// like 01 because of the timeline"). One row per car here now, visitors first
// and loud, residents quiet (the first 5, then "Show all"). Every row's bar
// sits on ONE axis from yesterday 6 PM to now, starting when the car came in;
// a car here since before 6 PM yesterday starts at the left edge with an
// "earlier" notch. Pure; `scripts/onProperty.test.mjs`.

import { countWord, words } from './carIdentity.js';
import { durText, hourLabel, msAtClock, todayStartMs } from './dayParts.js';
import { fitsFilter, fitsQuery } from './dayTimeline.js';

/** Residents shown before "Show all". */
export const RESIDENTS_FIRST = 5;

const list = (v) => (Array.isArray(v) ? v : []);
const pctOf = (t, a) => Math.round(((Math.min(Math.max(t, a.start), a.end) - a.start) / a.span) * 10000) / 100;

/**
 * The shared clock: yesterday 6 PM (today's midnight in the lot less six
 * hours, DST-safe) to now. `ticks`: 6 PM, 12 AM, 6 AM, 12 PM, 6 PM, each only
 * when it is at least 18% short of Now so its label never runs into the Now
 * pill (about 45px wide on an axis of about 300px);
 * `wide` ticks are dropped on a phone (spec: 6 PM · 12 AM · 6 AM · Now).
 */
export function axis(now = Date.now()) {
  const midnight = todayStartMs(now);
  const start = midnight - 6 * 3600000;
  const end = Math.max(now, start + 60000);
  const a = { start, end, span: end - start };
  const marks = [
    { label: hourLabel(18), at: start, wide: false },
    { label: hourLabel(0), at: midnight, wide: false },
    { label: hourLabel(6), at: msAtClock(now, 360), wide: false },
    { label: hourLabel(12), at: msAtClock(now, 720), wide: true },
    { label: hourLabel(18), at: msAtClock(now, 1080), wide: true },
  ];
  a.ticks = marks
    .map(m => ({ ...m, pct: pctOf(m.at, a) }))
    .filter((m, i) => i === 0 || (m.at > start && m.pct <= 82));
  return a;
}

/** A car's bar on the axis: `{left: 0..100, early}` (early: here since before the axis starts). */
export function barOf(car, a) {
  const t = Number.isFinite(car?.enteredAt) ? car.enteredAt : a.end;
  return { left: pctOf(t, a), early: t < a.start };
}

/** The boxed time-here: "19 h 21 m", "Over 3 days" past 72 hours. */
export function stayText(car) {
  return durText(car?.minutes);
}

/** Longest here first (oldest arrival first), or newest first. */
export function sortCars(cars, mode = 'longest') {
  const dir = mode === 'newest' ? -1 : 1;
  return [...list(cars)].sort((a, b) => dir * ((a.enteredAt ?? 0) - (b.enteredAt ?? 0)));
}

/**
 * The two sections. `{visitors, residents, residentsTotal, residentsMatch,
 * residentsHidden, residentsOpen, toggle}`: with "No parking pass" the
 * residents are hidden (and say so); otherwise the first 5 unless Everyone,
 * a search, or "Show all" (`resAll`) is on.
 */
export function sections(cars, { filter = 'visitors', q = '', resAll = false, sort = 'longest' } = {}) {
  const sorted = sortCars(list(cars).filter(c => c.here), sort);
  const searching = !!String(q).trim();
  const visitors = sorted.filter(c => !c.resident && fitsQuery(c, q) && (filter !== 'none' || fitsFilter(c, 'none')));
  const allRes = sorted.filter(c => c.resident);
  const hidden = filter === 'none';
  const match = hidden ? [] : allRes.filter(c => fitsQuery(c, q));
  const open = resAll || filter === 'all' || searching;
  return {
    visitors,
    residents: open ? match : match.slice(0, RESIDENTS_FIRST),
    residentsTotal: allRes.length,
    residentsMatch: match.length,
    residentsHidden: hidden,
    residentsOpen: open,
    toggle: filter !== 'all' && !searching && match.length > RESIDENTS_FIRST,
  };
}

/** Previous / Next on On Property: the visitors shown, then the residents shown. */
export function flatOrder(sec) {
  return [...list(sec?.visitors), ...list(sec?.residents)];
}

/** "20 cars on the property" and "5 visitors · 15 residents". */
export function hereHeadline(cars) {
  const W = words();
  const here = list(cars).filter(c => c.here);
  const v = here.filter(c => !c.resident).length;
  return {
    title: countWord(here.length, 'car on the property', 'cars on the property'),
    lead: countWord(v, W.low, W.lows),
    tail: countWord(here.length - v, 'resident', 'residents'),
  };
}

/** The panel's counter: "Visitor 2 of 5 · longest here first". */
export function counterText(car, sec, sort = 'longest') {
  const W = words();
  const group = car?.resident ? list(sec?.residents) : list(sec?.visitors);
  const i = group.findIndex(c => c.key === car?.key);
  const order = sort === 'newest' ? 'newest first' : 'longest here first';
  return `${car?.resident ? 'Resident' : W.one} ${i + 1} of ${group.length} · ${order}`;
}

/** "Show all 15 residents" / "Show the first 5 only". */
export function residentsToggleLabel(sec, resAll) {
  return resAll ? `Show the first ${RESIDENTS_FIRST} only` : `Show all ${sec.residentsMatch} residents`;
}

/** "15 residents are hidden while you look at cars with no parking pass." */
export function residentsHiddenText(sec) {
  return `${countWord(sec.residentsTotal, 'resident is', 'residents are')} hidden while you look at cars with no parking pass.`;
}

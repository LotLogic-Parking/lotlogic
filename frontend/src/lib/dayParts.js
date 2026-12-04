// ── The parts of the office's day (spec 2026-12-02 §3, §8) ─────
//
// The leasing office's Today and On Property read time as parts of the day,
// never as a bare clock to convert in the head (owner, R3: "a reader must
// know at a glance whether something happened at night, in the morning, the
// afternoon or the evening"). Pure: an instant in, the period, its name, its
// icon and the words out, all in the lot's time zone (America/New_York,
// lib/lotdate.js). `scripts/dayParts.test.mjs` covers it, DST days included.
//
// Minutes are counted on the lot's CLOCK for today ("6:37 PM" is 1117 on any
// day, also the two DST days), and as real elapsed minutes before today's
// midnight (yesterday 11:16 PM is -44) or after tonight's.

import { LOT_TIMEZONE, lotDayBound } from './lotdate.js';
import { fmtETClock } from './holdTime.js';
import { spanPhrase } from './presence.js';

/** The four parts of a day, by clock minutes, and Yesterday before them. */
export const PERIODS = Object.freeze([
  Object.freeze({ key: 'overnight', name: 'Overnight', from: 0, to: 360, icon: 'moon', night: true, when: 'overnight' }),
  Object.freeze({ key: 'morning', name: 'Morning', from: 360, to: 720, icon: 'rise', night: false, when: 'this morning' }),
  Object.freeze({ key: 'afternoon', name: 'Afternoon', from: 720, to: 1020, icon: 'sun', night: false, when: 'this afternoon' }),
  Object.freeze({ key: 'evening', name: 'Evening', from: 1020, to: 1440, icon: 'moon', night: true, when: 'this evening' }),
]);
export const YESTERDAY = Object.freeze({ key: 'yesterday', name: 'Yesterday', from: -Infinity, to: 0, icon: 'past', night: true, when: 'yesterday' });

/** Past this many minutes a stay reads "Over 3 days" (a missed exit read, owner rule 2026-11-30). */
export const LONG_STAY_MINUTES = 72 * 60;

const ymdFmt = new Intl.DateTimeFormat('en-CA', { timeZone: LOT_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const hmFmt = new Intl.DateTimeFormat('en-US', { timeZone: LOT_TIMEZONE, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: LOT_TIMEZONE, weekday: 'short', month: 'short', day: 'numeric' });
const longDayFmt = new Intl.DateTimeFormat('en-US', { timeZone: LOT_TIMEZONE, weekday: 'long', month: 'long', day: 'numeric' });

/** An ISO string, a Date or epoch ms → epoch ms, or null. */
export function toMs(when) {
  if (when === null || when === undefined || when === '') return null;
  if (typeof when === 'number') return Number.isFinite(when) ? when : null;
  const t = when instanceof Date ? when.getTime() : Date.parse(when);
  return Number.isFinite(t) ? t : null;
}

/** "2026-12-01": the lot's calendar day of an instant. */
export function etYmd(when) {
  const t = toMs(when);
  return t === null ? '' : ymdFmt.format(new Date(t));
}

/** The lot's clock at an instant, as minutes after its midnight (0..1439). */
export function clockMinutes(when) {
  const t = toMs(when);
  if (t === null) return null;
  const [h, m] = hmFmt.format(new Date(t)).split(':').map(Number);
  return (h % 24) * 60 + m;
}

/** "2026-12-01" + n days, by the calendar (no time zone involved). */
export function addDays(ymd, n) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Epoch ms of the lot's midnight that starts `ymd` (DST-safe, lib/lotdate.js). */
export function dayStartMs(ymd) {
  return Date.parse(lotDayBound(ymd, 'start'));
}

/** Epoch ms of the lot's midnight that starts the day of `now`. */
export function todayStartMs(now = Date.now()) {
  return dayStartMs(etYmd(now));
}

/**
 * Minutes after today's midnight in the lot (today = the lot's day of `now`):
 * the clock for an instant today, else real elapsed minutes from that
 * midnight (negative before it). Null for a missing time.
 */
export function etMinutes(when, now = Date.now()) {
  const t = toMs(when);
  if (t === null) return null;
  if (etYmd(t) === etYmd(now)) return clockMinutes(t);
  return Math.floor((t - todayStartMs(now)) / 60000);
}

/** The period of a minute count from etMinutes: 'yesterday' before today's midnight. */
export function periodOf(min) {
  if (!Number.isFinite(min)) return null;
  if (min < 0) return YESTERDAY;
  const m = Math.min(min, 1439);
  return PERIODS.find(p => m >= p.from && m < p.to) || PERIODS[PERIODS.length - 1];
}

/** The period a clock minute (0..1439) falls in, whatever the day: for an older time's icon and name. */
export function periodAtClock(clockMin) {
  if (!Number.isFinite(clockMin)) return null;
  const m = ((clockMin % 1440) + 1440) % 1440;
  return PERIODS.find(p => m >= p.from && m < p.to);
}

/** "12 AM", "6 AM", "12 PM", "5 PM" for an hour 0..24. */
export function hourLabel(h) {
  const m = ((h % 24) + 24) % 24;
  return `${(m % 12) || 12} ${m < 12 ? 'AM' : 'PM'}`;
}

/** "5:16 PM" from clock minutes. */
export function clockLabel(min) {
  if (!Number.isFinite(min)) return '';
  const m = ((Math.floor(min) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${(h % 12) || 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "Mon Nov 30" in the lot's time. */
export function shortDay(when) {
  const t = toMs(when);
  return t === null ? '' : dayFmt.format(new Date(t)).replace(',', '');
}

/** "Tuesday, December 1" in the lot's time. */
export function longDay(when) {
  const t = toMs(when);
  return t === null ? '' : longDayFmt.format(new Date(t));
}

/**
 * Where an instant sits in the office's day, for a two-line label:
 * `{key, period, time, icon, night}`: today → the period ("Evening"),
 * yesterday → "Yesterday", older → "Mon Nov 30", tomorrow → "Tomorrow". The
 * icon follows the clock of that time (a moon for overnight and evening).
 */
export function periodParts(when, now = Date.now()) {
  const t = toMs(when);
  if (t === null) return null;
  const today = etYmd(now);
  const day = etYmd(t);
  const clock = clockMinutes(t);
  const atClock = periodAtClock(clock);
  const time = fmtETClock(t);
  if (day === today) return { key: atClock.key, period: atClock.name, time, icon: atClock.icon, night: atClock.night };
  let period;
  if (day === addDays(today, -1)) period = 'Yesterday';
  else if (day === addDays(today, 1)) period = 'Tomorrow';
  else period = shortDay(t);
  const key = day < today ? 'yesterday' : 'later';
  return { key, period, time, icon: atClock.icon, night: atClock.night };
}

/** "Evening · 5:16 PM", "Yesterday · 11:16 PM", "Mon Nov 30 · 9:40 PM". */
export function periodLabel(when, now = Date.now()) {
  const p = periodParts(when, now);
  return p ? `${p.period} · ${p.time}` : '';
}

/** "1 h 21 m", "2 d 3 h"; past 72 hours "Over 3 days" (a missed exit read is the usual cause). */
export function durText(minutes) {
  if (!Number.isFinite(minutes)) return '';
  if (minutes > LONG_STAY_MINUTES) return 'Over 3 days';
  return spanPhrase(minutes);
}

/**
 * When a pass ends, for a sentence: "9:12 PM" today, "tomorrow 1:47 PM",
 * else "Thu Dec 3, 1:47 PM".
 */
export function untilText(when, now = Date.now()) {
  const t = toMs(when);
  if (t === null) return '';
  const today = etYmd(now);
  const day = etYmd(t);
  const clock = fmtETClock(t);
  if (day === today) return clock;
  if (day === addDays(today, 1)) return `tomorrow ${clock}`;
  return `${shortDay(t)}, ${clock}`;
}

/**
 * Epoch ms of today's clock minute `min` in the lot (today = the lot's day of
 * `now`). A DST day's missing or doubled hour is resolved to the clock the
 * lot shows; a minute past 1440 runs on into tomorrow.
 */
export function msAtClock(now, min) {
  let t = todayStartMs(now) + min * 60000;
  if (min >= 0 && min < 1440) {
    const c = clockMinutes(t);
    if (c !== null && c !== min && Math.abs(c - min) <= 60) t += (min - c) * 60000;
  }
  return t;
}

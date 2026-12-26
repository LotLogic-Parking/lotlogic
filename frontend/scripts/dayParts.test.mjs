// Tests for frontend/src/lib/dayParts.js - the parts of the office's day, in the lot's time.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LONG_STAY_MINUTES, PERIODS, addDays, clockLabel, clockMinutes, durText, etMinutes, etYmd, hourLabel, msAtClock,
  periodAtClock, periodLabel, periodOf, periodParts, todayStartMs, untilText,
} from '../src/lib/dayParts.js';

const NOW = Date.parse('2026-12-01T23:37:00Z'); // Tue Dec 1, 6:37 PM in Charlotte (EST)

test('the four parts of the day cover the clock with no gap', () => {
  assert.deepEqual(PERIODS.map(p => [p.key, p.from, p.to]), [
    ['overnight', 0, 360], ['morning', 360, 720], ['afternoon', 720, 1020], ['evening', 1020, 1440],
  ]);
  assert.deepEqual(PERIODS.map(p => p.icon), ['moon', 'rise', 'sun', 'moon']);
});

test('etYmd and clockMinutes are the lot\'s, not UTC', () => {
  assert.equal(etYmd(NOW), '2026-12-01');
  assert.equal(clockMinutes(NOW), 18 * 60 + 37);
  // 2 AM UTC on Dec 2 is still Dec 1 in Charlotte.
  assert.equal(etYmd('2026-12-02T02:00:00Z'), '2026-12-01');
  assert.equal(clockMinutes('2026-12-02T04:59:00Z'), 23 * 60 + 59);
});

test('etMinutes: today\'s clock, negative before midnight, null for nothing', () => {
  assert.equal(etMinutes('2026-12-01T22:16:00Z', NOW), 17 * 60 + 16); // 5:16 PM
  assert.equal(etMinutes('2026-12-01T05:00:00Z', NOW), 0);            // midnight
  assert.equal(etMinutes('2026-12-01T04:16:00Z', NOW), -44);          // yesterday 11:16 PM
  assert.equal(etMinutes(null, NOW), null);
  assert.equal(etMinutes('not a time', NOW), null);
});

test('etMinutes on the DST days follows the clock the lot shows', () => {
  // Sun Nov 1 2026: clocks fall back at 2 AM. 3:00 AM EST is 08:00 UTC.
  const fall = Date.parse('2026-11-01T20:00:00Z');
  assert.equal(etMinutes('2026-11-01T08:00:00Z', fall), 180);
  // Sun Mar 8 2026: clocks spring forward. 3:30 AM EDT is 07:30 UTC.
  const spring = Date.parse('2026-03-08T20:00:00Z');
  assert.equal(etMinutes('2026-03-08T07:30:00Z', spring), 210);
  // Yesterday across the fall-back: Oct 31 11 PM EDT (Nov 1 03:00 UTC) is an hour before midnight.
  assert.equal(etMinutes('2026-11-01T03:00:00Z', fall), -60);
});

test('todayStartMs and msAtClock land on the lot\'s midnight and clock', () => {
  assert.equal(new Date(todayStartMs(NOW)).toISOString(), '2026-12-01T05:00:00.000Z');
  assert.equal(new Date(msAtClock(NOW, 360)).toISOString(), '2026-12-01T11:00:00.000Z');
  const fall = Date.parse('2026-11-01T20:00:00Z');
  assert.equal(new Date(todayStartMs(fall)).toISOString(), '2026-11-01T04:00:00.000Z');
  assert.equal(clockMinutes(msAtClock(fall, 360)), 360); // 6 AM after the switch
});

test('periodOf and periodAtClock', () => {
  assert.equal(periodOf(-44).key, 'yesterday');
  assert.equal(periodOf(0).key, 'overnight');
  assert.equal(periodOf(359).key, 'overnight');
  assert.equal(periodOf(360).key, 'morning');
  assert.equal(periodOf(719).key, 'morning');
  assert.equal(periodOf(720).key, 'afternoon');
  assert.equal(periodOf(1019).key, 'afternoon');
  assert.equal(periodOf(1020).key, 'evening');
  assert.equal(periodOf(1500).key, 'evening');
  assert.equal(periodOf(NaN), null);
  assert.equal(periodAtClock(-60).key, 'evening');
});

test('periodLabel reads today, yesterday and older days', () => {
  assert.equal(periodLabel('2026-12-01T22:16:00Z', NOW), 'Evening · 5:16 PM');
  assert.equal(periodLabel('2026-12-01T12:58:00Z', NOW), 'Morning · 7:58 AM');
  assert.equal(periodLabel('2026-12-01T04:16:00Z', NOW), 'Yesterday · 11:16 PM');
  assert.equal(periodLabel('2026-11-30T02:40:00Z', NOW), 'Sun Nov 29 · 9:40 PM');
  assert.equal(periodLabel(null, NOW), '');
  const p = periodParts('2026-12-01T04:16:00Z', NOW);
  assert.equal(p.key, 'yesterday');
  assert.equal(p.icon, 'moon');
  assert.equal(periodParts('2026-12-02T18:00:00Z', NOW).period, 'Tomorrow');
});

test('hourLabel and clockLabel', () => {
  assert.deepEqual([0, 6, 12, 17, 23, 24].map(hourLabel), ['12 AM', '6 AM', '12 PM', '5 PM', '11 PM', '12 AM']);
  assert.equal(clockLabel(1117), '6:37 PM');
  assert.equal(clockLabel(-44), '11:16 PM');
  assert.equal(clockLabel(5), '12:05 AM');
});

test('durText: spanPhrase, then "Over 3 days" past 72 hours', () => {
  assert.equal(durText(81), '1 h 21 m');
  assert.equal(durText(12), '12 m');
  assert.equal(durText(1161), '19 h 21 m');
  assert.equal(durText(60 * 50), '2 d 2 h');
  assert.equal(durText(LONG_STAY_MINUTES), '3 d 0 h');
  assert.equal(durText(LONG_STAY_MINUTES + 1), 'Over 3 days');
  assert.equal(durText(null), '');
});

test('untilText: today, tomorrow, else the day', () => {
  assert.equal(untilText('2026-12-02T02:12:00Z', NOW), '9:12 PM');
  assert.equal(untilText('2026-12-02T18:47:00Z', NOW), 'tomorrow 1:47 PM');
  assert.equal(untilText('2026-12-03T18:47:00Z', NOW), 'Thu Dec 3, 1:47 PM');
  assert.equal(untilText(undefined, NOW), '');
});

test('addDays walks the calendar across months and years', () => {
  assert.equal(addDays('2026-12-01', -1), '2026-11-30');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

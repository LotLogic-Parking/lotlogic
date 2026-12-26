// Tests for frontend/src/lib/sunTimes.js - sunrise and sunset at a property, for the night shading.
import test from 'node:test';
import assert from 'node:assert/strict';
import { daylightStops, isNight, sunForDay, sunTimes } from '../src/lib/sunTimes.js';
import { clockLabel } from '../src/lib/dayParts.js';

const CHARLOTTE = { lat: 35.2271, lng: -80.8431 };
const near = (got, want, tol, msg) => assert.ok(Math.abs(got - want) <= tol, `${msg}: ${clockLabel(got)} is not within ${tol} m of ${clockLabel(want)}`);

test('Charlotte on Dec 1: sunrise about 7:14 AM, sunset about 5:12 PM', () => {
  const s = sunTimes(CHARLOTTE.lat, CHARLOTTE.lng, '2026-12-01');
  near(s.sunrise, 7 * 60 + 14, 3, 'sunrise');
  near(s.sunset, 17 * 60 + 12, 3, 'sunset');
  assert.ok(s.sunsetMs > s.sunriseMs);
});

test('Charlotte in summer (EDT): sunrise about 6:12 AM, sunset about 8:40 PM on Jun 21', () => {
  const s = sunTimes(CHARLOTTE.lat, CHARLOTTE.lng, '2026-06-21');
  near(s.sunrise, 6 * 60 + 12, 4, 'sunrise');
  near(s.sunset, 20 * 60 + 40, 4, 'sunset');
});

test('no coordinates, bad coordinates or a bad day: null', () => {
  assert.equal(sunTimes(null, -80, '2026-12-01'), null);
  assert.equal(sunTimes(35, '', '2026-12-01'), null);
  assert.equal(sunTimes(95, -80, '2026-12-01'), null);
  assert.equal(sunTimes(35, -80, 'Dec 1'), null);
  assert.equal(sunForDay(null, '2026-12-01'), null);
  assert.equal(sunForDay({ lat: null, lng: null }, '2026-12-01'), null);
});

test('numeric strings from the database are read', () => {
  assert.ok(sunForDay({ lat: '35.2271000', lng: '-80.8431000' }, '2026-12-01'));
});

test('polar night and polar day have no sunrise: null, never a guess', () => {
  assert.equal(sunTimes(78, 15, '2026-12-21'), null);
  assert.equal(sunTimes(78, 15, '2026-06-21'), null);
});

test('isNight', () => {
  const s = { sunrise: 434, sunset: 1032 };
  assert.equal(isNight(0, s), true);
  assert.equal(isNight(433, s), true);
  assert.equal(isNight(434, s), false);
  assert.equal(isNight(1031, s), false);
  assert.equal(isNight(1032, s), true);
  assert.equal(isNight(500, null), false);
});

test('daylightStops over one day: night, fade, day, fade, night', () => {
  const s = sunTimes(CHARLOTTE.lat, CHARLOTTE.lng, '2026-12-01');
  const start = Date.parse('2026-12-01T05:00:00Z');
  const end = Date.parse('2026-12-02T05:00:00Z');
  const stops = daylightStops(start, end, [s]);
  assert.deepEqual(stops.map(x => x.night), [true, true, false, false, true, true]);
  assert.equal(stops[0].pct, 0);
  assert.equal(stops.at(-1).pct, 100);
  // Sunrise lands near 7:14 / 24 h ≈ 30%.
  assert.ok(Math.abs(stops[2].pct - 30.1) < 0.5, String(stops[2].pct));
  assert.deepEqual(daylightStops(start, end, [null]), []);
  assert.deepEqual(daylightStops(end, start, [s]), []);
});

test('daylightStops from yesterday 6 PM to now starts at night', () => {
  const y = sunTimes(CHARLOTTE.lat, CHARLOTTE.lng, '2026-11-30');
  const t = sunTimes(CHARLOTTE.lat, CHARLOTTE.lng, '2026-12-01');
  const start = Date.parse('2026-11-30T23:00:00Z'); // Mon 6 PM
  const now = Date.parse('2026-12-01T23:37:00Z');   // Tue 6:37 PM
  const stops = daylightStops(start, now, [y, t]);
  assert.equal(stops[0].night, true);
  assert.equal(stops.at(-1).night, true);
  assert.ok(stops.some(x => !x.night));
});

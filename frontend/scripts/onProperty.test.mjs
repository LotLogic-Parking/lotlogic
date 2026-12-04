// Tests for frontend/src/lib/onProperty.js - On Property's shared clock, sort and sections.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RESIDENTS_FIRST, axis, barOf, counterText, flatOrder, hereHeadline, residentsHiddenText, residentsToggleLabel, sections,
  sortCars, stayText,
} from '../src/lib/onProperty.js';
import { toCar } from '../src/lib/carIdentity.js';

const NOW = Date.parse('2026-12-01T23:37:00Z'); // Tue 6:37 PM in Charlotte
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const car = (plate, min, pass = null) => toCar({ session_id: `s-${plate}`, plate, entered_at: ago(min), minutes_here: min, pass }, NOW);
const res = (unit) => ({ kind: 'long_term', status: 'approved', unit });
const pass = (unit) => ({ kind: 'short_term', status: 'active', unit, until: new Date(NOW + 600 * 60000).toISOString() });

const cars = [
  car('JHV6706', 1161),                 // yesterday 11:16 PM
  car('MCJ8789', 699),                  // 6:58 AM
  car('MEX9047', 198, pass('4930')),    // 3:19 PM
  car('OLD0001', 2000),                 // before yesterday 6 PM
  ...Array.from({ length: 7 }, (_, i) => car(`RES000${i}`, 100 + i * 60, res(`49${i}0`))),
];

test('axis: yesterday 6 PM to now, ticks short of Now', () => {
  const a = axis(NOW);
  assert.equal(new Date(a.start).toISOString(), '2026-11-30T23:00:00.000Z');
  assert.equal(a.end, NOW);
  assert.deepEqual(a.ticks.map(t => t.label), ['6 PM', '12 AM', '6 AM', '12 PM']);
  assert.equal(a.ticks[0].pct, 0);
  assert.ok(Math.abs(a.ticks[1].pct - 24.37) < 0.05, String(a.ticks[1].pct));
  assert.deepEqual(a.ticks.map(t => t.wide), [false, false, false, true]);
  // At 2 AM only 6 PM and 12 AM fit; at 1 AM 12 AM would run into the Now pill.
  assert.deepEqual(axis(Date.parse('2026-12-01T07:00:00Z')).ticks.map(t => t.label), ['6 PM', '12 AM']);
  assert.deepEqual(axis(Date.parse('2026-12-01T06:00:00Z')).ticks.map(t => t.label), ['6 PM']);
  // At 2:30 PM, 12 PM (about 88% along) is dropped so it never overlaps Now.
  assert.deepEqual(axis(Date.parse('2026-12-01T19:30:00Z')).ticks.map(t => t.label), ['6 PM', '12 AM', '6 AM']);
});

test('axis on the fall-back day still starts at 6 PM the evening before', () => {
  const now = Date.parse('2026-11-01T22:00:00Z'); // Sun Nov 1, 5 PM EST
  assert.equal(new Date(axis(now).start).toISOString(), '2026-10-31T22:00:00.000Z'); // Sat 6 PM EDT
});

test('barOf: starts at arrival; before the axis it starts at the edge with a notch', () => {
  const a = axis(NOW);
  const j = barOf(cars[0], a);
  assert.equal(j.early, false);
  assert.ok(Math.abs(j.left - 21.3) < 0.2, String(j.left));
  assert.deepEqual(barOf(cars[3], a), { left: 0, early: true });
});

test('stayText: the boxed duration, "Over 3 days" past 72 h', () => {
  assert.equal(stayText(cars[0]), '19 h 21 m');
  assert.equal(stayText(car('LONG', 73 * 60)), 'Over 3 days');
});

test('sortCars: longest here first, or newest first', () => {
  assert.deepEqual(sortCars(cars.slice(0, 4)).map(c => c.plate), ['OLD0001', 'JHV6706', 'MCJ8789', 'MEX9047']);
  assert.deepEqual(sortCars(cars.slice(0, 4), 'newest').map(c => c.plate), ['MEX9047', 'MCJ8789', 'JHV6706', 'OLD0001']);
});

test('sections: visitors loud, the first 5 residents, Show all', () => {
  const s = sections(cars);
  assert.deepEqual(s.visitors.map(c => c.plate), ['OLD0001', 'JHV6706', 'MCJ8789', 'MEX9047']);
  assert.equal(s.residents.length, RESIDENTS_FIRST);
  assert.equal(s.residentsTotal, 7);
  assert.equal(s.toggle, true);
  assert.equal(residentsToggleLabel(s, false), 'Show all 7 residents');
  assert.equal(residentsToggleLabel(s, true), 'Show the first 5 only');
  assert.equal(sections(cars, { resAll: true }).residents.length, 7);
  assert.equal(sections(cars, { filter: 'all' }).residents.length, 7);
  assert.equal(sections(cars, { filter: 'all' }).toggle, false);
});

test('sections: No parking pass hides residents and says so', () => {
  const s = sections(cars, { filter: 'none' });
  assert.deepEqual(s.visitors.map(c => c.plate), ['OLD0001', 'JHV6706', 'MCJ8789']);
  assert.equal(s.residents.length, 0);
  assert.equal(s.residentsHidden, true);
  assert.equal(residentsHiddenText(s), '7 residents are hidden while you look at cars with no parking pass.');
});

test('sections: a search finds by plate or unit, residents included', () => {
  const s = sections(cars, { q: '4930' });
  assert.deepEqual(s.visitors.map(c => c.plate), ['MEX9047']);
  assert.deepEqual(s.residents.map(c => c.plate), ['RES0003']);
  assert.equal(s.toggle, false);
});

test('headline, flat order and the counter', () => {
  assert.deepEqual(hereHeadline(cars), { title: '11 cars on the property', lead: '4 visitors', tail: '7 residents' });
  const s = sections(cars);
  const flat = flatOrder(s);
  assert.equal(flat.length, 9);
  assert.equal(counterText(flat[1], s), 'Visitor 2 of 4 · longest here first');
  assert.equal(counterText(flat[5], s, 'newest'), 'Resident 2 of 5 · newest first');
});

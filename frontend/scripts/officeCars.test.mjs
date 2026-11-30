// Tests for frontend/src/lib/officeCars.js - the office's cars on the property, by what they need.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAR_STATUS, ENDS_SOON_MINUTES, FILTER_LABELS, GROUP_TITLES, carCounts, carKind, carLine, carPhoto, carPhotos, carStatus, filterCars, filterChips,
  groupCars, groupTitle, matchesCar, orderedCars, passMinutesLeft, passSplitLine, seenLabel, timeLabel,
} from '../src/lib/officeCars.js';

const NOW = Date.parse('2026-11-29T20:45:00Z'); // Sun 3:45 PM in Charlotte
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const later = (min) => new Date(NOW + min * 60000).toISOString();

const car = (plate, minutesHere, pass, extra = {}) => ({
  session_id: `s-${plate}`, plate, minutes_here: minutesHere, entered_at: ago(minutesHere), pass,
  entry_photo_url: `https://photos.test/${plate}.jpg`, camera_name: 'Entrance camera', vehicle: 'gray Honda Civic', ...extra,
});
const longTerm = (unit, status = 'approved') => ({ kind: 'long_term', status, unit, name: 'Pat Example' });
const shortTerm = (minutesLeft, unit = '305') => ({ kind: 'short_term', status: 'active', unit, until: later(minutesLeft), minutes_left: minutesLeft });

const rows = [
  car('CX58546', 400, longTerm('112')),
  car('GMB1192', 280, shortTerm(45)),
  car('PNX4821', 47, null),
  car('TRK5530', 5, null),
  car('KJR2210', 90, longTerm('214', 'pending')),
  car('MNV3318', 200, shortTerm(75, '101')),
  car('WTR7713', 30, shortTerm(600, '216')),
  car('OLD0001', 300, shortTerm(-20, '9')),
  car('DSP0002', 160, null, { dispatched: true }),
];

test('carKind: no pass, ended, sent → none; 2 hours or less → soon; pending → wait; else pass', () => {
  const kinds = Object.fromEntries(rows.map(r => [r.plate, carKind(r, NOW)]));
  assert.deepEqual(kinds, {
    CX58546: 'pass', GMB1192: 'soon', PNX4821: 'none', TRK5530: 'none', KJR2210: 'wait',
    MNV3318: 'soon', WTR7713: 'pass', OLD0001: 'none', DSP0002: 'none',
  });
  // Exactly at the edge still "ends soon"; a pass with no end known is covered.
  assert.equal(carKind(car('EDGE', 1, shortTerm(ENDS_SOON_MINUTES)), NOW), 'soon');
  assert.equal(carKind(car('NOEND', 1, { kind: 'short_term', status: 'active' }), NOW), 'pass');
  assert.equal(carKind(car('GONE', 1, { kind: 'short_term', status: 'expired' }), NOW), 'none');
  // A car our boot team was sent to is "none" even with a pass on the row.
  assert.equal(carKind(car('DSP', 1, longTerm('1'), { dispatched: true }), NOW), 'none');
});

test('the four statuses have words, and the words say "parking pass" only', () => {
  assert.deepEqual(Object.values(CAR_STATUS).map(s => s.text), ['No parking pass', 'Pass ends soon', 'Waiting for you', 'Parking pass']);
  for (const r of rows) assert.doesNotMatch(carLine(r, NOW), /resident|visitor|guest|temporary|permanent|driver|\$/i);
});

test('passMinutesLeft ticks from `until` and falls back to the server count', () => {
  assert.equal(passMinutesLeft(shortTerm(45), NOW), 45);
  assert.equal(passMinutesLeft({ kind: 'short_term', minutes_left: 12 }, NOW), 12);
  assert.equal(passMinutesLeft(longTerm('1'), NOW), null);
  assert.equal(passMinutesLeft(null, NOW), null);
});

test('carLine: the one line under the plate', () => {
  const line = (plate, extra) => carLine(rows.find(r => r.plate === plate), NOW, extra);
  assert.equal(line('PNX4821'), 'No parking pass on file');
  assert.equal(line('PNX4821', { bootRequest: { id: 1 } }), 'Boot request waiting for you');
  assert.equal(line('TRK5530'), '10 m to register');
  assert.equal(line('DSP0002'), 'Our boot team was sent');
  assert.equal(line('OLD0001'), 'Parking pass ended');
  assert.equal(line('GMB1192'), 'Pass ends 4:30 PM · Unit 305');
  assert.equal(line('KJR2210'), 'Unit 214 · registration waiting for you');
  assert.equal(line('CX58546'), 'Unit 112 · parking pass');
  assert.equal(line('WTR7713'), 'Unit 216 · pass ends 1:45 AM');
  assert.equal(carLine({ plate: 'X', pass: { kind: 'long_term', status: 'approved' } }, NOW), 'Parking pass');
});

test('groups and order: what needs the office first', () => {
  const g = groupCars(rows, NOW);
  assert.deepEqual(g.none.map(r => r.plate), ['OLD0001', 'DSP0002', 'PNX4821', 'TRK5530']); // longest here first
  assert.deepEqual(g.soon.map(r => r.plate), ['GMB1192', 'MNV3318']);                      // ends soonest first
  assert.deepEqual(g.wait.map(r => r.plate), ['KJR2210']);
  assert.deepEqual(g.pass.map(r => r.plate), ['WTR7713', 'CX58546']);                     // newest arrival first
  assert.deepEqual(orderedCars(rows, NOW).map(r => r.plate).slice(0, 5), ['OLD0001', 'DSP0002', 'PNX4821', 'TRK5530', 'GMB1192']);
  assert.deepEqual(groupCars(null, NOW), { none: [], soon: [], wait: [], pass: [] });
});

test('counts, chips and the split line', () => {
  const c = carCounts(rows, NOW);
  assert.deepEqual(c, { all: 9, none: 4, soon: 2, wait: 1, pass: 2 });
  assert.deepEqual(filterChips(c).map(x => `${x.label} ${x.count}`), ['All 9', 'No pass 4', 'Pass ends soon 2', 'Waiting for you 1', 'Parking pass 2']);
  // "Waiting for you" only shows when a car is waiting.
  assert.deepEqual(filterChips({ ...c, wait: 0 }).map(x => x.key), ['all', 'none', 'soon', 'pass']);
  assert.equal(passSplitLine(rows, NOW), '4 with a parking pass · 5 without');
});

test('filter and search: a chip, then plate, unit, name or the car', () => {
  assert.deepEqual(filterCars(rows, { filter: 'soon' }, NOW).map(r => r.plate), ['GMB1192', 'MNV3318']);
  assert.deepEqual(filterCars(rows, { q: 'pnx-48' }, NOW).map(r => r.plate), ['PNX4821']);
  assert.deepEqual(filterCars(rows, { q: '214' }, NOW).map(r => r.plate), ['KJR2210']);
  assert.equal(filterCars(rows, { q: 'honda' }, NOW).length, rows.length);
  assert.equal(filterCars(rows, { filter: 'none', q: 'TRK' }, NOW).length, 1);
  assert.equal(matchesCar({ plate: 'A1', vehicle: '' }, 'honda'), false);
});

test('seenLabel: the clock today, Yesterday, else the day', () => {
  assert.equal(seenLabel(ago(47), NOW), '2:58 PM');
  assert.equal(seenLabel(ago(24 * 60), NOW), 'Yesterday');
  assert.equal(seenLabel(ago(4 * 24 * 60), NOW), 'Wed Nov 25');
  assert.equal(seenLabel(null, NOW), '');
});

test('carPhoto(s): the entry photo and when it was seen, never the camera; no photo, nothing', () => {
  const p = carPhoto(rows[2], NOW);
  assert.equal(p.url, 'https://photos.test/PNX4821.jpg');
  assert.equal(p.plate, 'PNX4821');
  assert.equal(p.camera, undefined);
  assert.equal(p.at, rows[2].entered_at);
  assert.equal(p.status.text, 'No parking pass');
  assert.equal(carPhoto({ plate: 'X', entry_photo_url: '' }, NOW), null);
  assert.equal(carPhotos([...rows, { plate: 'NOPHOTO' }], NOW).length, rows.length);
});

test('audience "lotlogic" (LotLogic\'s own Today / Vehicles): the waiting words are not "for you"', () => {
  const L = { audience: 'lotlogic' };
  const wait = car('KJR2210', 90, longTerm('214', 'pending'));
  const none = car('PNX4821', 47, null);
  assert.equal(carStatus(wait, NOW, L).text, 'Waiting for approval');
  assert.equal(carStatus(wait, NOW, L).key, 'wait');
  assert.equal(carStatus(none, NOW, L).text, 'No parking pass');
  assert.equal(carLine(wait, NOW, L), 'Unit 214 · waiting for approval');
  assert.equal(carLine(none, NOW, { ...L, bootRequest: { id: 'b1' } }), 'Boot request waiting on the office');
  assert.equal(carLine(none, NOW, L), carLine(none, NOW));
  assert.equal(filterChips({ all: 1, none: 0, soon: 0, wait: 1, pass: 0 }, L).find(c => c.key === 'wait').label, 'Waiting for approval');
  assert.equal(groupTitle('wait', L), 'Waiting for approval');
  assert.equal(groupTitle('none', L), GROUP_TITLES.none);
  assert.equal(carPhoto(wait, NOW, L).status.text, 'Waiting for approval');
  assert.equal(carPhotos([wait], NOW, L)[0].status.text, 'Waiting for approval');
  for (const text of [carLine(wait, NOW, L), carLine(none, NOW, { ...L, bootRequest: { id: 'b1' } }), groupTitle('wait', L)]) {
    assert.doesNotMatch(text, /\byou\b/i);
  }
});

test('the office\'s words do not change (audience left out, or "office")', () => {
  const wait = car('KJR2210', 90, longTerm('214', 'pending'));
  const none = car('PNX4821', 47, null);
  for (const o of [undefined, { audience: 'office' }]) {
    assert.equal(carStatus(wait, NOW, o).text, 'Waiting for you');
    assert.equal(carStatus(wait, NOW, o), CAR_STATUS.wait);
    assert.equal(carLine(wait, NOW, o), 'Unit 214 · registration waiting for you');
    assert.equal(carLine(none, NOW, { ...(o || {}), bootRequest: { id: 'b1' } }), 'Boot request waiting for you');
    assert.equal(filterChips({ all: 1, none: 0, soon: 0, wait: 1, pass: 0 }, o).find(c => c.key === 'wait').label, FILTER_LABELS.wait);
    assert.equal(groupTitle('wait', o), 'Waiting for you');
    assert.equal(carPhoto(wait, NOW, o).status.text, 'Waiting for you');
  }
});

test('timeLabel: when the car came in, and when it left only if that is on record', () => {
  assert.equal(timeLabel({ entered_at: new Date(ago(47)).toISOString() }, NOW), 'Came in 2:58 PM');
  assert.equal(timeLabel({ entered_at: new Date(ago(24 * 60)).toISOString() }, NOW), 'Came in Yesterday 3:45 PM');
  assert.equal(timeLabel({ entered_at: new Date(ago(4 * 24 * 60)).toISOString() }, NOW), 'Came in Wed Nov 25, 3:45 PM');
  assert.equal(timeLabel({ entered_at: new Date(ago(120)).toISOString(), exited_at: new Date(ago(30)).toISOString() }, NOW), 'Came in 1:45 PM · Left 3:15 PM');
  assert.equal(timeLabel({ entered_at: new Date(ago(120)).toISOString(), exited_at: null }, NOW), 'Came in 1:45 PM');
  assert.equal(timeLabel({ entered_at: null, exited_at: new Date(ago(30)).toISOString() }, NOW), '');
  // Never how long the car has been here.
  assert.doesNotMatch(timeLabel({ entered_at: new Date(ago(3 * 24 * 60)).toISOString(), minutes_here: 4320 }, NOW), /Here|\bd\b|days?/);
});

// Tests for frontend/src/lib/officeToday.js - the office's Today screen, pure half.
import test from 'node:test';
import assert from 'node:assert/strict';
import { etDateKey, findPlate, goLiveLabel, plateVerdict } from '../src/lib/officeToday.js';
import { queueRows } from '../src/lib/permitsQueue.js';

const NOW = Date.parse('2026-11-16T19:30:00Z'); // Mon 2:30 PM in Charlotte

const resident = (n, over = {}) => ({ plate: `RES${n}`, minutes_here: 30, pass: { kind: 'long_term', status: 'approved', name: `R${n}` }, ...over });
const visitor = (n) => ({ plate: `VIS${n}`, minutes_here: 10, pass: { kind: 'short_term', status: 'active', minutes_left: 300 } });
const presence = (residents, visitors, hasCameras = true) => ({
  has_cameras: hasCameras,
  on_property: [...Array.from({ length: residents }, (_, i) => resident(i)), ...Array.from({ length: visitors }, (_, i) => visitor(i))],
});

const rows = queueRows({
  residents: [
    { id: 'r1', plate_text: 'ABC1234', unit_number: '214', holder_name: 'Jane Smith', status: 'approved', vehicle: '2019 Honda Civic, gray' },
    { id: 'r2', plate_text: 'PLK5521', unit_number: '108', holder_name: 'Marcus Webb', status: 'pending', vehicle: 'white Toyota RAV4' },
    { id: 'r3', plate_text: 'OLD0001', unit_number: '5', holder_name: 'Gone', status: 'rejected' },
  ],
  guests: [
    { id: 'g1', plate_text: 'GST7120', host_unit: '205', visitor_name: 'Rahul Nair', status: 'active', valid_until: '2026-11-18T23:30:00Z' },
    { id: 'g2', plate_text: 'GST9008', host_unit: '310', visitor_name: 'Ben Kim', status: 'active', valid_until: '2026-11-14T19:30:00Z' },
  ],
});

test('go-live dates are calendar days in Charlotte', () => {
  assert.equal(goLiveLabel('2027-01-01'), 'Jan 1, 2027');
  assert.equal(goLiveLabel('nope'), '');
  assert.equal(goLiveLabel(null), '');
  // 11 PM on the 16th in Charlotte is already the 17th in UTC.
  assert.equal(etDateKey(Date.parse('2026-11-17T04:00:00Z')), '2026-11-16');
});

test('findPlate: plates match on letters and digits only', () => {
  const out = findPlate('abc-1234', { permitsRows: rows, now: NOW });
  assert.equal(out.verdict, 'resident');
  assert.equal(out.row.id, 'r1');
  assert.equal(findPlate(' gst 7120 ', { permitsRows: rows, now: NOW }).verdict, 'visitor');
  assert.equal(findPlate('PLK 5521', { permitsRows: rows, now: NOW }).verdict, 'pending');
  assert.equal(findPlate('', { permitsRows: rows, now: NOW }), null);
});

test('findPlate: an ended or denied pass is not registered; an active hold covers the car', () => {
  assert.equal(findPlate('GST9008', { permitsRows: rows, now: NOW }).verdict, 'not_registered');
  assert.equal(findPlate('OLD0001', { permitsRows: rows, now: NOW }).verdict, 'not_registered');
  const holds = [{ id: 'h1', kind: 'hold', status: 'active', plate: 'XYZ9999', expires_at: '2026-11-18T19:30:00Z' }, { id: 't1', kind: 'tow', status: 'active', plate: 'TOW1111' }];
  const held = findPlate('xyz 9999', { permitsRows: rows, holds, now: NOW });
  assert.equal(held.verdict, 'hold');
  assert.equal(held.hold.id, 'h1');
  // A tow request is not a hold.
  assert.equal(findPlate('TOW1111', { permitsRows: rows, holds, now: NOW }).verdict, 'not_registered');
  assert.equal(findPlate('NOPE123', { permitsRows: rows, holds, now: NOW }).verdict, 'not_registered');
});

test('findPlate: a car on the property now is noted', () => {
  const out = findPlate('VIS0', { permitsRows: rows, onProperty: presence(0, 1).on_property, now: NOW });
  assert.equal(out.verdict, 'not_registered');
  assert.equal(out.here.plate, 'VIS0');
});

test('plateVerdict: every verdict has a word, and a tone that is never colour alone', () => {
  const words = ['resident', 'visitor', 'pending', 'hold', 'not_registered'].map(v => plateVerdict({ verdict: v, row: null }, 'The Volaire'));
  assert.deepEqual(words.map(w => w.word), ['Registered', 'Parking pass', 'Waiting for approval', 'On hold', 'Not registered']);
  assert.deepEqual(words.map(w => w.tone), ['green', 'green', 'info', 'info', 'red']);
  assert.equal(plateVerdict(findPlate('ABC1234', { permitsRows: rows, now: NOW }), 'The Volaire').detail, 'Unit 214 · 2019 Honda Civic, gray');
  assert.equal(plateVerdict(findPlate('NOPE', { permitsRows: rows, now: NOW }), 'The Volaire').detail, 'No parking pass at The Volaire.');
  assert.match(plateVerdict(findPlate('GST7120', { permitsRows: rows, now: NOW }), 'X').detail, /^Unit 205 · until Wed Nov 18, 6:30 PM$/);
  assert.equal(plateVerdict(null, 'X'), null);
});


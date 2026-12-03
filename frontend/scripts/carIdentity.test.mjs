// Tests for frontend/src/lib/carIdentity.js - Resident / Visitor and the glyph, on the office dashboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VISITOR_WORD, carKey, countWord, describeCar, identityOf, toCar, words } from '../src/lib/carIdentity.js';

const NOW = Date.parse('2026-12-01T23:37:00Z'); // Tue 6:37 PM in Charlotte
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const later = (min) => new Date(NOW + min * 60000).toISOString();
const row = (pass, extra = {}) => ({ session_id: 's1', plate: 'MEX9047', minutes_here: 81, entered_at: ago(81), pass, ...extra });

test('one word makes every non-resident word', () => {
  assert.equal(VISITOR_WORD, 'Visitor');
  assert.deepEqual(words(), { one: 'Visitor', many: 'Visitors', low: 'visitor', lows: 'visitors' });
  assert.deepEqual(words('Guest'), { one: 'Guest', many: 'Guests', low: 'guest', lows: 'guests' });
  assert.equal(countWord(1, 'visitor', 'visitors'), '1 visitor');
  assert.equal(countWord(3, 'visitor', 'visitors'), '3 visitors');
  assert.equal(countWord(0, 'visitor', 'visitors', 'No visitors'), 'No visitors');
});

test('a resident: house, "Resident · Unit 4916"', () => {
  const id = identityOf(row({ kind: 'long_term', status: 'approved', unit: '4916' }), NOW);
  assert.deepEqual(id, { kind: 'res', glyph: 'house', who: 'Resident · Unit 4916', resident: true, pending: false });
  assert.equal(identityOf(row({ kind: 'long_term', status: 'approved', unit: '' }), NOW).who, 'Resident');
});

test('a resident waiting on the office, and on LotLogic\'s screen', () => {
  const r = row({ kind: 'long_term', status: 'pending', unit: '4916' });
  assert.equal(identityOf(r, NOW).who, 'Resident · Unit 4916 · registration waiting for you');
  assert.equal(identityOf(r, NOW, { audience: 'lotlogic' }).who, 'Resident · Unit 4916 · registration waiting for approval');
});

test('a visitor with a parking pass: ticket, from the unit, until the time', () => {
  const id = identityOf(row({ kind: 'short_term', status: 'active', unit: '4930', until: '2026-12-02T02:12:00Z' }), NOW);
  assert.equal(id.kind, 'pass');
  assert.equal(id.glyph, 'ticket');
  assert.equal(id.who, 'Visitor · Parking pass from Unit 4930 · until 9:12 PM');
  const tomorrow = identityOf(row({ kind: 'short_term', status: 'active', unit: '', until: '2026-12-02T18:47:00Z' }), NOW);
  assert.equal(tomorrow.who, 'Visitor · Parking pass · until tomorrow 1:47 PM');
});

test('a visitor\'s parking pass waiting for an answer', () => {
  const r = row({ kind: 'short_term', status: 'pending', unit: '4930' });
  assert.equal(identityOf(r, NOW).who, 'Visitor · Parking pass waiting for you');
  assert.equal(identityOf(r, NOW).pending, true);
  assert.equal(identityOf(r, NOW, { audience: 'lotlogic' }).who, 'Visitor · Parking pass waiting for approval');
});

test('no pass, an ended pass, a voided registration, a dispatched car: triangle, "Visitor · No parking pass"', () => {
  for (const r of [
    row(null),
    row({ kind: 'short_term', status: 'active', unit: '1', until: ago(5) }),
    row({ kind: 'long_term', status: 'void', unit: '1' }),
    row({ kind: 'short_term', status: 'active', until: later(60) }, { dispatched: true }),
  ]) {
    const id = identityOf(r, NOW);
    assert.equal(id.kind, 'nopass');
    assert.equal(id.glyph, 'triangle');
    assert.equal(id.who, 'Visitor · No parking pass');
  }
});

test('a car that left keeps the pass it came with', () => {
  const r = row({ kind: 'short_term', status: 'active', unit: '4909', until: ago(30) });
  assert.equal(identityOf(r, NOW, { left: true }).kind, 'pass');
  assert.equal(identityOf(r, NOW, { left: true }).who, 'Visitor · Parking pass from Unit 4909');
  assert.equal(identityOf(row({ kind: 'short_term', status: 'rejected' }), NOW, { left: true }).kind, 'nopass');
});

test('the words never call the pass anything but a parking pass', () => {
  const all = [
    row(null), row({ kind: 'short_term', status: 'active', unit: '2', until: later(30) }),
    row({ kind: 'short_term', status: 'pending' }), row({ kind: 'long_term', status: 'approved', unit: '3' }),
  ].map(r => identityOf(r, NOW).who).join(' ');
  assert.doesNotMatch(all, /visitor pass|guest pass|resident pass|permanent|temporary|driver/i);
});

test('toCar: here now and a car that left', () => {
  const here = toCar(row(null), NOW);
  assert.equal(here.here, true);
  assert.equal(here.enteredMin, 17 * 60 + 16);
  assert.equal(here.minutes, 81);
  assert.equal(here.leftAt, null);
  const left = toCar({ session_id: 's2', plate: 'rzt4410', entered_at: ago(300), exited_at: ago(60), pass: null }, NOW, { here: false });
  assert.equal(left.here, false);
  assert.equal(left.minutes, 240);
  assert.equal(left.leftMin, 17 * 60 + 37);
  assert.equal(left.key, carKey({ session_id: 's2', plate: 'RZT4410' }));
});

test('describeCar: the row, the pass, then the registration', () => {
  assert.equal(describeCar({ vehicle: 'silver Toyota Camry' }), 'Silver Toyota Camry');
  assert.equal(describeCar({ pass: { vehicle_color: 'Red', vehicle_make: 'Kia', vehicle_model: 'Soul' } }), 'Red Kia Soul');
  assert.equal(describeCar({}, { vehicle_color: 'Blue', vehicle_make: 'Subaru', vehicle_model: 'Outback' }), 'Blue Subaru Outback');
  assert.equal(describeCar({}), '');
});

// Tests for frontend/src/lib/plateCheck.js - the boot agent's plate check (Enforcement tab).
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootStart, canCheck, checkErrorText, checkPlate, checkPresentation, checkSuggestions, scanNote } from '../src/lib/plateCheck.js';
import { placementFromCheck, placementMissing } from '../src/agent/logic.js';

const NOW = Date.parse('2026-12-30T20:00:00Z');
const BANNED = /\b(resident|visitor|guest|temporary|permanent|driver)s?\b/i;
const MONEY = /\$|\bfee\b|\bfine\b/i;
const out = (verdict, detail = {}, over = {}) => ({ plate: 'ABC1234', property_name: 'Norman Lofts', strip_mall: false, verdict, detail, ...over });

test('a plate is checked normalized, and only with a property and two characters', () => {
  assert.equal(checkPlate(' abc-1234 '), 'ABC1234');
  assert.equal(checkPlate('ABCDEFGHIJKLMNOP').length, 12);
  assert.equal(canCheck({ propertyId: 'p1', plate: 'ab' }), true);
  assert.equal(canCheck({ propertyId: 'p1', plate: 'a-' }), false);
  assert.equal(canCheck({ propertyId: '', plate: 'ABC1234' }), false);
});

test('a covered car is green DO NOT BOOT and never offers the boot', () => {
  const covered = [
    out('resident', { unit: '4B', vehicle: 'white Honda Civic' }),
    out('guest', { unit: '7A', hours_left: 10, vehicle: '' }),
    out('pending', { unit: '4B', protected_until_local: 'Fri Jan 1, 2:05 PM ET' }),
    out('hold', { ref: 'H-12', expires_local: 'Thu Dec 31, 9:00 AM ET', note: 'mom visiting' }),
    out('do_not_tow', { note: 'Bakery van' }, { strip_mall: true }),
    out('paused', { ends_at: '2026-12-31T23:00:00Z', reason: 'snow', underlying: { verdict: 'not_registered', detail: {} } }),
  ];
  for (const o of covered) {
    const p = checkPresentation(o, NOW);
    assert.equal(p.tone, 'go', o.verdict);
    assert.match(p.signal, /^DO NOT BOOT/, o.verdict);
    assert.equal(p.canBoot, false, o.verdict);
  }
  assert.equal(checkPresentation(covered[0], NOW).reason, 'Parking pass · Unit 4B');
  assert.equal(checkPresentation(covered[0], NOW).car, 'white Honda Civic');
  assert.equal(checkPresentation(covered[1], NOW).reason, 'Parking pass · Unit 7A · 10h left');
  assert.match(checkPresentation(covered[3], NOW).reason, /^Hold H-12 by the office until Thu Dec 31, 9:00 AM ET · "mom visiting"$/);
  assert.equal(checkPresentation(covered[4], NOW).reason, 'On the do-not-tow list at Norman Lofts · Bakery van');
  const paused = checkPresentation(covered[5], NOW);
  assert.match(paused.reason, /^Enforcement is paused at Norman Lofts until .+ · snow$/);
  assert.equal(paused.after, 'After the pause: no parking pass here');
});

test('a car nothing covers offers the boot', () => {
  const none = checkPresentation(out('not_registered', { plate: 'ABC1234' }), NOW);
  assert.deepEqual([none.tone, none.signal, none.canBoot], ['stop', 'NO PARKING PASS', true]);
  assert.equal(none.reason, 'No parking pass or hold at Norman Lofts');
  const mall = checkPresentation(out('not_registered', {}, { strip_mall: true, property_name: 'Tryon Plaza' }), NOW);
  assert.equal(mall.signal, 'NOT ON THE DO-NOT-TOW LIST');
  assert.equal(mall.canBoot, true);
  const ended = checkPresentation(out('expired_guest', { unit: '7A', valid_until: '2026-12-30T15:00:00Z', vehicle: 'blue Kia Soul' }), NOW);
  assert.deepEqual([ended.signal, ended.reason, ended.car, ended.canBoot], ['PARKING PASS EXPIRED', 'Expired 5h ago · Unit 7A', 'blue Kia Soul', true]);
  assert.equal(checkPresentation(out('tow_requested', { ref: 'T-3' }), NOW).canBoot, true);
});

test('an answer this screen does not know never offers the boot', () => {
  for (const o of [null, {}, out('something_new')]) assert.equal(checkPresentation(o, NOW).canBoot, false);
});

test('the copy rule holds for every answer', () => {
  const all = ['resident', 'guest', 'pending', 'hold', 'do_not_tow', 'paused', 'expired_guest', 'tow_requested', 'not_registered', 'nope'];
  for (const v of all) {
    const p = checkPresentation(out(v, { unit: '1', underlying: { verdict: 'guest' } }), NOW);
    const words = [p.signal, p.reason, p.after, p.car].join(' ');
    assert.doesNotMatch(words, BANNED, v);
    assert.doesNotMatch(words, MONEY, v);
  }
  const sug = checkSuggestions(out('not_registered', {}, { suggestions: [{ plate: 'ABC1235', status: 'active', active_now: true, unit: '2' }] }));
  assert.doesNotMatch(sug[0].label, BANNED);
});

test('near misses show only under an answer that found nothing', () => {
  const suggestions = [
    { plate: 'ABC1235', status: 'active', active_now: true, unit: '2C' },
    { plate: 'ABC123', status: 'pending', active_now: true, unit: null },
    { plate: 'ABD1234', status: 'expired', active_now: false, unit: '9' },
    { plate: '' },
  ];
  assert.deepEqual(checkSuggestions(out('not_registered', {}, { suggestions })), [
    { plate: 'ABC1235', label: 'Parking pass · Unit 2C' },
    { plate: 'ABC123', label: 'Request waiting on the office' },
    { plate: 'ABD1234', label: 'Parking pass expired · Unit 9' },
  ]);
  assert.deepEqual(checkSuggestions(out('resident', {}, { suggestions })), []);
  assert.equal(checkSuggestions(out('paused', { underlying: { verdict: 'not_registered' } }, { suggestions })).length, 3);
  assert.deepEqual(checkSuggestions(null), []);
});

test('a failed check says so and is never a verdict', () => {
  assert.match(checkErrorText({}), /no connection/);
  assert.match(checkErrorText({ status: 404 }), /can't check plates at this property/);
  assert.match(checkErrorText({ status: 422 }), /whole plate/);
  assert.match(checkErrorText({ status: 500 }), /Try again/);
});

test('the scan note names the car that was read', () => {
  assert.match(scanNote(null), /Couldn't read the plate/);
  assert.match(scanNote({ plate: 'ABC1234', color: 'White', make: 'Toyota', model: 'Camry' }), /^Read from the photo: White Toyota Camry\./);
  assert.match(scanNote({ plate: 'ABC1234' }), /^Read from the photo\./);
});

test('Boot this car carries the scan into Boot a car, unless the plate is another car\'s', () => {
  const shot = { path: 'boot-photos/p/placing/plate-1.jpg', preview: 'blob:1', read: { plate: 'ABC1234', state: 'sc', make: 'Toyota', model: 'Camry', color: 'White' } };
  const start = bootStart({ propertyId: 'p1', plate: 'ABC1284', shot }); // the agent fixed one character
  assert.equal(start.plate_photo_path, shot.path);
  const f = placementFromCheck(start);
  assert.deepEqual([f.property_id, f.plate, f.plate_read, f.plate_state, f.make, f.plate_photo_path, f.plate_photo_preview],
    ['p1', 'ABC1284', 'ABC1234', 'SC', 'Toyota', shot.path, 'blob:1']);
  assert.deepEqual(placementMissing(f, { properties: [{ id: 'p1' }] }), ['photo of the boot on the car']);

  const other = bootStart({ propertyId: 'p1', plate: 'XYZ9876', shot }); // scanned one car, typed another
  assert.deepEqual(other, { property_id: 'p1', plate: 'XYZ9876' });
  const unread = bootStart({ propertyId: 'p1', plate: 'XYZ9876', shot: { path: 'x', preview: 'blob:2', read: null } });
  assert.equal(unread.plate_photo_path, 'x'); // the reader found nothing: the agent typed what is in the photo

  const typed = placementFromCheck(bootStart({ propertyId: 'p1', plate: 'xyz-9876', shot: null }));
  assert.deepEqual([typed.property_id, typed.plate, typed.plate_photo_path], ['p1', 'XYZ9876', '']);
  assert.equal(placementFromCheck(null).property_id, '');
});

// The office's full control over a parking pass, pure half (src/lib/officePasses.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  END_CHOICES, KIND_WORD, MAX_DAYS, canRestore, cleanPlate, doneText, editBody, endMs, formErrors, formFrom,
  fromLocalInput, giveBody, isLive, limitQuestion, limitYes, overLimitAfter, passError, passKind, passLine, paths,
  restoreBody, restoreNeedsEnd, toLocalInput, unitNowLine, vehicleBody,
} from '../src/lib/officePasses.js';
import { errorFromResponse } from '../src/lib/api.js';
import { statusTag } from '../src/lib/permitsQueue.js';

const NOW = Date.parse('2026-11-16T19:30:00Z');
const HOUR = 3600000;
const iso = (ms) => new Date(ms).toISOString();

const resident = (o = {}) => ({
  kind: 'resident', key: 'resident:r1', id: 'r1', plate_text: 'ABC1234', back_plate: null, unit_number: '214', holder_name: 'Pat Example',
  status: 'approved', active: true, phone: '(704) 555-0100', email: 'pat@example.com',
  vehicle_make: 'Honda', vehicle_model: 'Civic', vehicle_color: 'white', ...o,
});
const visitor = (o = {}) => ({
  kind: 'guest', key: 'guest:g1', id: 'g1', plate_text: 'VIS4821', back_plate: null, host_unit: '330', visitor_name: 'Jordan Monroe',
  status: 'active', valid_from: iso(NOW - 5 * HOUR), valid_until: iso(NOW + 67 * HOUR), phone: null, email: null,
  vehicle_make: 'Kia', vehicle_model: 'Forte', vehicle_color: 'White', ...o,
});
const filled = (o = {}) => ({ ...formFrom({}, { kind: 'resident' }), plate: 'NEW 123', color: 'blue', make: 'Ford', model: 'Escape', name: 'Pat Example', unit: '214', ...o });
const apiErr = (status, body) => errorFromResponse(status, body);

test('kinds: the API word from a permits row, a presence pass or the word; the screen says Resident / Visitor', () => {
  assert.equal(passKind(resident()), 'resident');
  assert.equal(passKind(visitor()), 'guest');
  assert.equal(passKind({ kind: 'long_term' }), 'resident');
  assert.equal(passKind({ kind: 'short_term' }), 'guest');
  assert.equal(passKind('guest'), 'guest');
  assert.equal(passKind({}), null);
  assert.deepEqual(KIND_WORD, { resident: 'Resident', guest: 'Visitor' });
  assert.equal(cleanPlate(' abc-12 3 '), 'ABC123');
});

test('formFrom pre-fills from a car\'s plate or a pass; a live Visitor pass keeps its own end', () => {
  const fromCar = formFrom({ plate: 'kmd 4821' }, { kind: 'guest', nowMs: NOW });
  assert.equal(fromCar.plate, 'KMD4821');
  assert.equal(fromCar.kind, 'guest');
  assert.equal(fromCar.end, '1d');
  const r = formFrom(resident(), { nowMs: NOW });
  assert.deepEqual([r.kind, r.name, r.unit, r.color, r.make, r.model], ['resident', 'Pat Example', '214', 'white', 'Honda', 'Civic']);
  const v = formFrom(visitor(), { nowMs: NOW });
  assert.equal(v.color, 'white', 'the color is lower-cased onto the list');
  assert.equal(v.end, 'pick');
  assert.equal(fromLocalInput(v.until), Math.floor((NOW + 67 * HOUR) / 60000) * 60000);
  const ended = formFrom(visitor({ status: 'expired', valid_until: iso(NOW - HOUR) }), { nowMs: NOW });
  assert.equal(ended.end, '1d', 'an ended pass starts at 1 day');
  assert.equal(formFrom({ vehicle_color: 'teal' }).color, '', 'a color not on the list is left for the office to choose');
});

test('the date-time box round-trips in the browser\'s zone and refuses anything partial', () => {
  const t = Date.parse('2026-11-17T15:30:00Z');
  assert.equal(fromLocalInput(toLocalInput(t)), t);
  assert.equal(toLocalInput(null), '');
  assert.equal(fromLocalInput('2026-11-17'), null);
  assert.equal(fromLocalInput(''), null);
});

test('formErrors: the car always; the person and unit unless only a vehicle is added; a Visitor\'s end within 365 days', () => {
  assert.deepEqual(formErrors('give', filled(), NOW), {});
  const blank = formErrors('give', formFrom({}, { kind: 'resident' }), NOW);
  assert.deepEqual(Object.keys(blank).sort(), ['color', 'make', 'model', 'name', 'plate', 'unit']);
  assert.deepEqual(Object.keys(formErrors('vehicle', { ...filled(), name: '', unit: '' }, NOW)), []);
  assert.ok(formErrors('give', filled({ plate: 'A' }), NOW).plate);
  assert.ok(formErrors('give', filled({ backPlate: 'new-123' }), NOW).backPlate, 'a rear plate the same as the front');
  assert.ok(formErrors('give', filled({ email: 'not-an-email' }), NOW).email);
  assert.equal(formErrors('give', filled({ email: '' }), NOW).email, undefined, 'email is optional');
  const g = (o) => formErrors('give', filled({ kind: 'guest', ...o }), NOW).end;
  assert.equal(g({ end: '30d' }), undefined);
  assert.match(g({ end: 'pick', until: '' }), /Choose when/);
  assert.match(g({ end: 'pick', until: toLocalInput(NOW - HOUR) }), /already passed/);
  assert.match(g({ end: 'pick', until: toLocalInput(NOW + (MAX_DAYS + 2) * 24 * HOUR) }), /365 days/);
  assert.equal(g({ end: 'pick', until: toLocalInput(NOW + 200 * 24 * HOUR) }), undefined, 'long passes are the office\'s call');
});

test('endMs: a choice counts from now; "Pick a date" reads the box', () => {
  assert.equal(endMs({ end: '1w' }, NOW), NOW + 168 * HOUR);
  assert.equal(END_CHOICES.find(c => c.id === 'pick').hours, null);
  const at = Math.floor((NOW + 5 * HOUR) / 60000) * 60000;
  assert.equal(endMs({ end: 'pick', until: toLocalInput(at) }, NOW), at);
});

test('giveBody: a Resident carries name and unit and the override only on yes; a Visitor carries hours or an end', () => {
  const r = giveBody('p1', filled({ backPlate: '', phone: '', email: ' a@b.co ' }));
  assert.deepEqual(r, {
    property_id: 'p1', plate_text: 'NEW123', back_plate: undefined, vehicle_make: 'Ford', vehicle_model: 'Escape', vehicle_color: 'blue',
    phone: undefined, email: 'a@b.co', holder_name: 'Pat Example', unit_number: '214',
  });
  assert.equal(giveBody('p1', filled(), { override: true }).override_unit_limit, true);
  const v = giveBody('p1', filled({ kind: 'guest', end: '3d' }));
  assert.equal(v.hours, 72);
  assert.equal(v.visitor_name, 'Pat Example');
  assert.equal(v.host_unit, '214');
  assert.equal('holder_name' in v, false);
  assert.equal('override_unit_limit' in giveBody('p1', filled({ kind: 'guest', end: '3d' }), { override: true }), false, 'a Visitor never counts against the unit');
  const at = Math.floor((NOW + 40 * 24 * HOUR) / 60000) * 60000;
  assert.equal(giveBody('p1', filled({ kind: 'guest', end: 'pick', until: toLocalInput(at) }), { nowMs: NOW }).valid_until, iso(at));
});

test('vehicleBody: only the car, and the override on yes', () => {
  assert.deepEqual(vehicleBody(filled({ backPlate: 'tr 9' })), { plate_text: 'NEW123', back_plate: 'TR9', vehicle_make: 'Ford', vehicle_model: 'Escape', vehicle_color: 'blue' });
  assert.equal(vehicleBody(filled(), { override: true }).override_unit_limit, true);
});

test('editBody: only what changed; cleared optional fields are null; an untouched end is not sent', () => {
  const row = resident();
  const same = formFrom(row, { nowMs: NOW });
  assert.deepEqual(editBody(row, same, { nowMs: NOW }), {}, 'nothing changed');
  assert.deepEqual(editBody(row, { ...same, plate: 'xyz 9', phone: '', unit: '215' }, { nowMs: NOW }),
    { plate_text: 'XYZ9', phone: null, unit_number: '215' });
  assert.equal(editBody(row, { ...same, unit: '215' }, { override: true, nowMs: NOW }).override_unit_limit, true);
  assert.deepEqual(editBody(row, same, { override: true, nowMs: NOW }), {}, 'no override on an empty edit');
  const v = visitor();
  const vf = { ...formFrom(v, { nowMs: NOW }), end: 'pick', until: toLocalInput(v.valid_until) };
  assert.deepEqual(editBody(v, vf, { nowMs: NOW }), {});
  assert.deepEqual(editBody(v, { ...vf, name: 'J. Monroe' }, { nowMs: NOW }), { visitor_name: 'J. Monroe' });
  assert.deepEqual(editBody(v, { ...vf, end: '4h' }, { nowMs: NOW }), { valid_until: iso(NOW + 4 * HOUR) }, 'shorter is allowed');
  const later = Math.floor((NOW + 30 * 24 * HOUR) / 60000) * 60000;
  assert.deepEqual(editBody(v, { ...vf, until: toLocalInput(later) }, { nowMs: NOW }), { valid_until: iso(later) }, 'longer than 72 hours');
  assert.equal('host_unit' in editBody(v, { ...vf, unit: '331' }, { nowMs: NOW }), true);
  assert.equal('unit_number' in editBody(v, { ...vf, unit: '331' }, { nowMs: NOW }), false, 'never a field of the other kind');
  const withBack = resident({ back_plate: 'TR9' });
  assert.deepEqual(editBody(withBack, { ...formFrom(withBack), backPlate: '' }), { back_plate: null });
});

test('live, restorable: removed, denied and ended passes come back; towed and revoked stay', () => {
  assert.equal(isLive(resident(), NOW), true);
  assert.equal(isLive(resident({ status: 'void', active: false }), NOW), false);
  assert.equal(isLive(visitor(), NOW), true);
  assert.equal(isLive(visitor({ valid_until: iso(NOW - HOUR) }), NOW), false, 'past its end on the clock');
  assert.equal(canRestore(resident({ status: 'void', active: false }), NOW), true);
  assert.equal(canRestore(resident({ status: 'rejected' }), NOW), true);
  assert.equal(canRestore(resident(), NOW), false);
  for (const status of ['void', 'rejected', 'cancelled', 'expired']) assert.equal(canRestore(visitor({ status }), NOW), true, status);
  for (const status of ['towed', 'revoked', 'pending']) assert.equal(canRestore(visitor({ status }), NOW), false, status);
  assert.equal(canRestore(visitor({ valid_until: iso(NOW - HOUR) }), NOW), true, 'still active on the server, ended on the clock');
  assert.equal(canRestore(visitor(), NOW), false);
});

test('restore: a Visitor whose end passed needs a new one; others send an empty body unless overriding', () => {
  assert.equal(restoreNeedsEnd(resident({ status: 'void' }), NOW), false);
  assert.equal(restoreNeedsEnd(visitor({ status: 'void' }), NOW), false, 'its own end is still ahead');
  const ended = visitor({ status: 'expired', valid_until: iso(NOW - HOUR) });
  assert.equal(restoreNeedsEnd(ended, NOW), true);
  assert.deepEqual(restoreBody(resident({ status: 'void' }), {}, { nowMs: NOW }), {});
  assert.deepEqual(restoreBody(resident({ status: 'void' }), {}, { override: true, nowMs: NOW }), { override_unit_limit: true });
  assert.deepEqual(restoreBody(ended, { end: '1d' }, { nowMs: NOW }), { hours: 24 });
});

test('the unit\'s limit, in plain words, before the office says yes', () => {
  assert.equal(limitQuestion({ unit: '214', registered: 1, limit: 1 }), 'Unit 214 already has 1 of 1 vehicle. Add this one anyway?');
  assert.equal(limitQuestion({ unit: 'Apt 3', registered: 2, limit: 2 }, 'move'), 'Apt 3 already has 2 of 2 vehicles. Move this one there anyway?');
  assert.equal(limitQuestion({ unit: '9', registered: 3, limit: 2 }, 'restore'), 'Unit 9 already has 3 of 2 vehicles. Restore this one anyway?');
  assert.equal(limitYes('add'), 'Add anyway');
  assert.deepEqual(unitNowLine({ unit: '214', registered: 1, limit: 1 }), { text: 'Unit 214 has 1 of 1 vehicle. This one will go over its limit.', over: true });
  assert.deepEqual(unitNowLine({ unit: '214', registered: 1, limit: 2 }), { text: 'Unit 214 has 1 of 2 vehicles.', over: false });
  assert.deepEqual(unitNowLine({ unit: '214', registered: 3, limit: null }), { text: 'Unit 214 has 3 vehicles.', over: false });
  assert.equal(unitNowLine(null), null);
  assert.equal(overLimitAfter({ unit: '214', registered: 2, limit: 1, over_limit: true }), 'Unit 214 now has 2 vehicles; its limit is 1.');
  assert.equal(overLimitAfter({ unit: '214', registered: 1, limit: 1, over_limit: false }), '');
});

test('passError: every backend code reads as a sentence; the limit asks; a gone pass refreshes', () => {
  const limit = passError(apiErr(409, { detail: 'unit_vehicle_limit', unit: '214', registered: 1, limit: 1 }));
  assert.deepEqual(limit.limit, { unit: '214', registered: 1, limit: 1 });
  assert.equal(limit.text, 'Unit 214 already has 1 of 1 vehicle. Add this one anyway?');
  assert.deepEqual(passError(apiErr(400, { detail: 'vehicle_required', missing: ['vehicle_color'] })).field, 'color');
  assert.equal(passError(apiErr(400, { detail: 'plate_invalid' })).field, 'plate');
  assert.equal(passError(apiErr(400, { detail: 'back_plate_same_as_front' })).field, 'backPlate');
  assert.equal(passError(apiErr(400, { detail: 'valid_until_too_far', max_days: 365 })).field, 'end');
  assert.match(passError(apiErr(409, { detail: 'plate_already_active', unit_number: '102', holder_name: 'Angela Brooks' })).text, /already has a parking pass \(Unit 102, Angela Brooks\)/);
  assert.match(passError(apiErr(409, { detail: 'visitor_pass_active', valid_until: '2026-11-19T15:30:00Z' })).text, /until Thu Nov 19, 10:30 AM/);
  assert.match(passError(apiErr(409, { detail: 'PLATE_HOLD: this plate is on a 24-hour hold until …' })).text, /24-hour hold/);
  assert.equal(passError(apiErr(409, { detail: 'pass_is_void' })).refresh, true);
  assert.equal(passError(apiErr(409, { detail: 'pass_not_restorable', status: 'towed' })).refresh, true);
  assert.equal(passError(apiErr(404, { detail: 'Pass not found' })).refresh, true);
  assert.match(passError(new Error('fetch failed')).text, /Couldn’t reach LotLogic/);
  assert.match(passError(apiErr(422, { detail: [{ msg: 'field required' }] })).text, /field required/);
  assert.match(passError(apiErr(500, null)).text, /Try again/);
});

test('paths', () => {
  assert.equal(paths.unitVehicles('p 1', 'A-1/2'), '/apartment/passes/unit-vehicles?property_id=p%201&unit=A-1%2F2');
  assert.equal(paths.give('guest'), '/apartment/passes/guest');
  assert.equal(paths.give('resident'), '/apartment/passes/resident');
  assert.equal(paths.vehicle('r1'), '/apartment/passes/resident/r1/vehicles');
  assert.equal(paths.edit(visitor()), '/apartment/passes/guest/g1');
  assert.equal(paths.restore(resident()), '/apartment/passes/resident/r1/restore');
});

test('what the office is told after it worked', () => {
  assert.equal(passLine(resident()), 'ABC1234 · Unit 214 · Pat Example');
  assert.equal(doneText('give', { kind: 'resident', pass: resident({ plate_text: 'NEW123' }), unit_vehicles: { unit: '214', registered: 1, limit: 1, over_limit: false } }),
    'NEW123 has a parking pass for Unit 214.');
  assert.equal(doneText('give', { kind: 'guest', pass: visitor({ valid_until: '2026-11-19T15:30:00Z' }) }),
    'VIS4821 has a parking pass until Thu Nov 19, 10:30 AM, visiting Unit 330.');
  assert.equal(doneText('vehicle', { kind: 'resident', pass: resident({ plate_text: 'NEW123' }), unit_vehicles: { unit: '214', registered: 2, limit: 1, over_limit: true } }),
    'NEW123 added to Unit 214. Unit 214 now has 2 vehicles; its limit is 1.');
  assert.equal(doneText('edit', { kind: 'resident', pass: resident() }), 'Saved. ABC1234’s parking pass is up to date.');
  assert.equal(doneText('restore', { kind: 'resident', pass: resident() }), 'ABC1234 has its parking pass back.');
});

test('no office sentence names a pass class or says permanent / temporary', () => {
  const words = [
    limitQuestion({ unit: '1', registered: 1, limit: 1 }),
    ...['plate_invalid', 'pass_is_void', 'pass_not_removed', 'pass_not_restorable', 'visitor_pass_active', 'plate_already_active',
      'pass_not_editable', 'pass_pending', 'source_pass_not_active', 'valid_until_timezone_required']
      .map(code => passError(apiErr(409, { detail: code })).text),
    doneText('give', { kind: 'guest', pass: visitor() }),
  ].join(' ');
  assert.doesNotMatch(words, /\b(visitor|guest|resident)s?\s+pass(es)?\b/i);
  assert.doesNotMatch(words, /\b(permanent|temporary|driver)\b/i);
});

test('edit: a pass with no color, make or model on file changes its phone without re-entering the car', () => {
  const legacy = resident({ vehicle_make: null, vehicle_model: null, vehicle_color: null, vehicle_description: 'silver sedan' });
  const f = { ...formFrom(legacy, { kind: 'resident', nowMs: NOW }), phone: '(704) 555-0199' };
  assert.deepEqual(formErrors('edit', f, NOW, { row: legacy }), {});
  assert.deepEqual(editBody(legacy, f, { nowMs: NOW }), { phone: '(704) 555-0199' });
  // Changing one part of the car asks for all three, as the server does.
  const e = formErrors('edit', { ...f, color: 'blue' }, NOW, { row: legacy });
  assert.deepEqual(Object.keys(e).sort(), ['make', 'model']);
  // Without the row (give) the car is always required.
  assert.deepEqual(Object.keys(formErrors('give', f, NOW)).sort(), ['color', 'make', 'model']);
});

test('a Visitor pass past its end that the sweep has not marked yet is restorable with a new end', () => {
  const ended = visitor({ status: 'active', valid_until: iso(NOW - HOUR) });
  assert.equal(canRestore(ended, NOW), true);
  assert.equal(restoreNeedsEnd(ended, NOW), true);
  assert.deepEqual(restoreBody(ended, { end: '1d' }, { nowMs: NOW }), { hours: 24 });
});

test('the new refusals read as sentences beside the right field or read the list again', () => {
  assert.equal(passError(apiErr(409, { detail: 'pass_not_editable', status: 'towed' })).refresh, true);
  assert.equal(passError(apiErr(409, { detail: 'pass_pending' })).field, 'end');
  assert.equal(passError(apiErr(409, { detail: 'source_pass_not_active', status: 'void', active: false })).refresh, true);
  assert.equal(passError(apiErr(400, { detail: 'valid_until_timezone_required' })).field, 'end');
});

test('a long-term pass cancelled with active false reads Cancelled and can be restored, not edited', () => {
  const soft = resident({ status: 'approved', active: false });
  assert.equal(statusTag(soft, NOW).text, 'Cancelled');
  assert.equal(isLive(soft, NOW), false);
  assert.equal(canRestore(soft, NOW), true);
  assert.equal(statusTag(resident(), NOW).text, 'Approved');
});

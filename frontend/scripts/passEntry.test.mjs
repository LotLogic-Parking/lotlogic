// Tests for frontend/src/lib/passEntry.js — "Register a parking pass".
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMMON_COLORS, COPY, DURATIONS, MORE_COLORS, emptyPass, firstBadStep, registerError, requestBody,
  stepErrors, summaryLine, doneLine, colorLabel, enterClosesKeyboard,
} from '../src/lib/passEntry.js';
import { VEHICLE_COLORS } from '../src/shared/aptFlow.js';

const full = (over = {}) => ({ ...emptyPass(), plate: 'abc 1234', color: 'black', make: ' Honda ', model: 'Civic', unit: '214', ...over });

test('step 1: the plate must have two letters or numbers and not be a state', () => {
  assert.deepEqual(stepErrors(1, full()), {});
  assert.deepEqual(stepErrors(1, full({ plate: '' })), { plate: COPY.errors.plate });
  assert.deepEqual(stepErrors(1, full({ plate: ' - ' })), { plate: COPY.errors.plate });
  assert.deepEqual(stepErrors(1, full({ plate: 'NC' })), { plate: COPY.errors.plateState });
  assert.deepEqual(stepErrors(1, full({ paperTag: true, tagExp: 'nope' })), { tagExp: COPY.errors.tagExp });
  assert.deepEqual(stepErrors(1, full({ paperTag: true, tagExp: '' })), {}, 'the tag date is optional');
});

test('step 2: color, make and model are all required (rule R8)', () => {
  assert.deepEqual(stepErrors(2, full()), {});
  assert.deepEqual(Object.keys(stepErrors(2, full({ color: '', make: ' ', model: '' }))), ['color', 'make', 'model']);
  assert.deepEqual(stepErrors(2, full({ color: 'mauve' })), { color: COPY.errors.color });
  assert.deepEqual(stepErrors(2, full({ color: 'other' })), {}, '"Other" is on the backend list');
});

test('step 3: everything optional, but an email given must look like one', () => {
  assert.deepEqual(stepErrors(3, full({ unit: '' })), {});
  assert.deepEqual(stepErrors(3, full({ email: 'pat@' })), { email: COPY.errors.email });
  assert.deepEqual(stepErrors(3, full({ email: 'pat@example.com' })), {});
});

test('firstBadStep finds the earliest step with a problem', () => {
  assert.equal(firstBadStep(full()), 0);
  assert.equal(firstBadStep(full({ model: '' })), 2);
  assert.equal(firstBadStep(full({ plate: '', model: '' })), 1);
});

test('requestBody: every field the old form sent, plus the vehicle, plate normalized', () => {
  const body = requestBody('prop-1', full({ name: ' Pat ', phone: '', email: 'pat@example.com', stayHours: 48, paperTag: true, tagExp: '2026-12-31' }), 'key-1');
  assert.deepEqual(body, {
    property_id: 'prop-1',
    plate_text: 'ABC1234',
    visitor_name: 'Pat',
    host_unit: '214',
    phone: null,
    email: 'pat@example.com',
    stay_hours: 48,
    is_temp_tag: true,
    tag_expiration: '2026-12-31',
    vehicle_make: 'Honda',
    vehicle_model: 'Civic',
    vehicle_color: 'black',
    submission_idempotency_key: 'key-1',
  });
  assert.equal(requestBody('p', full({ paperTag: false, tagExp: '2026-12-31' }), 'k').tag_expiration, null, 'no tag, no date');
  assert.equal(requestBody('p', emptyPass(), 'k').stay_hours, 24, 'one day by default, as before');
});

test('the durations are the old form\'s, all inside the endpoint\'s 1–72 hours', () => {
  assert.deepEqual(DURATIONS.map(d => d.hours), [4, 8, 12, 24, 48, 72]);
});

test('the colors: the common ones first, the rest behind Other, together the backend list', () => {
  assert.deepEqual([...COMMON_COLORS, ...MORE_COLORS, 'other'].sort(), [...VEHICLE_COLORS].sort());
  assert.equal(colorLabel('gray'), 'Gray');
  assert.equal(colorLabel('other'), 'Other');
});

test('summary and done lines', () => {
  assert.equal(summaryLine(full()), 'black Honda Civic · Unit 214 · 1 day');
  assert.equal(summaryLine(full({ unit: '' , stayHours: 4 })), 'black Honda Civic · 4 hours');
  assert.match(doneLine({ valid_until: '2026-12-01T20:00:00Z' }, full(), 'en-US'), /^Unit 214 · until Dec 1, \d{1,2}:00 [AP]M$/);
  assert.equal(doneLine({}, full({ unit: '' })), '');
});

test('registerError: codes become sentences and send the user to the right step', () => {
  const e = (status, body) => ({ status, body, code: typeof body?.detail === 'string' ? body.detail : undefined, message: 'raw' });
  assert.deepEqual(registerError(e(400, { detail: 'vehicle_required', missing: ['vehicle_model', 'vehicle_color'] })),
    { step: 2, field: 'model', message: COPY.errors.vehicle });
  assert.deepEqual(registerError(e(400, { detail: 'vehicle_color_invalid' })), { step: 2, field: 'color', message: COPY.errors.color });
  assert.deepEqual(registerError(e(400, { detail: 'plate_text too short' })), { step: 1, field: 'plate', message: COPY.errors.plate });
  assert.deepEqual(registerError(e(404, { detail: 'not found' })), { step: 3, field: null, message: COPY.errors.notYours });
  assert.deepEqual(registerError(e(422, { detail: [{ loc: ['body', 'email'], msg: 'value is not a valid email address' }] })),
    { step: 3, field: 'email', message: COPY.errors.email });
  assert.deepEqual(registerError(e(500, { detail: 'registration_failed' })), { step: 3, field: null, message: COPY.errors.generic });
  assert.deepEqual(registerError(new TypeError('Failed to fetch')), { step: 3, field: null, message: COPY.errors.generic });
});

test('no copy names a fee or uses a banned pass word', () => {
  const words = /\b(resident|visitor|permanent|temporary|guest|driver)s?\b/i;
  const walk = (v) => (typeof v === 'string' ? [v] : typeof v === 'function' ? [String(v(1, 'X'))] : Object.values(v).flatMap(walk));
  for (const s of walk(COPY)) {
    assert.doesNotMatch(s, words, s);
    assert.doesNotMatch(s, /\$\s?\d/, s);
  }
});

test('last step: Enter (the phone keyboard\'s "done") puts the keyboard away instead of registering', () => {
  const key = (k, extra = {}) => {
    const e = { key: k, prevented: false, blurred: false, nativeEvent: { isComposing: false, keyCode: 13 }, ...extra };
    e.preventDefault = () => { e.prevented = true; };
    e.currentTarget = { blur: () => { e.blurred = true; } };
    return e;
  };
  const enter = key('Enter');
  enterClosesKeyboard(enter);
  assert.equal(enter.prevented, true, 'no form submit, so no pass sent');
  assert.equal(enter.blurred, true, 'the keyboard closes');

  const typing = key('2');
  enterClosesKeyboard(typing);
  assert.equal(typing.prevented, false);
  assert.equal(typing.blurred, false);

  const composing = key('Enter', { nativeEvent: { isComposing: true, keyCode: 229 } });
  enterClosesKeyboard(composing);
  assert.equal(composing.prevented, false, 'an IME confirming a word is left alone');
});

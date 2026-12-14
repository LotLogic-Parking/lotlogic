// Tests for frontend/src/agent/logic.js: the Enforcement Agent screen's rules. LotLogic fields keyed boots only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ago, attestation, bootActions, bootCounts, bootNotices, bootStatus, bootSubline, cashMissing, cashReleaseText, dollarsToCents,
  editPlacement, emergencyReady, esc, freeBoots, initials, lockBody, newPlacement, normPlate, bootPauseNotice, placementNotes,
  PLACEMENT_PHOTO, RELEASE_VERSION, signPlacement, stepMissing, stickerUrl,
} from '../src/agent/logic.js';

const NOW = Date.parse('2026-11-16T15:00:00Z');
const PNG = 'data:image/png;base64,AAAA';
const PHOTO = 'boot-photos/x/b1/lock-1.jpg';
const BOOT = { id: 'b1', label: 'Boot 7', qr_code: 'K7Q2M9XA' };

// ── the list ────────────────────────────────────────────────────────────────
test('bootStatus: on a car, released (take it off), otherwise ready', () => {
  assert.deepEqual(bootStatus({ deployment_status: 'active' }), { tone: 'on', text: 'On a car' });
  assert.deepEqual(bootStatus({ deployment_status: 'release_authorized' }), { tone: 'done', text: 'Released, take it off' });
  assert.deepEqual(bootStatus({ deployment_status: 'unlocked' }), { tone: 'grey', text: 'Ready' });
  assert.deepEqual(bootStatus({ deployment_status: null }), { tone: 'grey', text: 'Ready' });
  assert.deepEqual(bootStatus(null), { tone: 'grey', text: 'Ready' });
});

test('bootSubline: the car it is on, or ready; nothing about check-ins', () => {
  assert.equal(bootSubline({ deployment_status: 'active', plate_text: 'KMD4821' }), 'On KMD4821');
  assert.equal(bootSubline({ deployment_status: 'release_authorized', plate_text: 'KMD4821' }), 'On KMD4821');
  assert.equal(bootSubline({ deployment_status: null }), 'Ready · key lock');
});

test('bootCounts and freeBoots: free, on cars, to take off', () => {
  const boots = [
    { id: 'a', label: 'Boot 10' },
    { id: 'b', label: 'Boot 2', deployment_status: 'active' },
    { id: 'c', label: 'Boot 1', deployment_status: 'unlocked' },
    { id: 'd', label: 'Boot 3', deployment_status: 'release_authorized' },
  ];
  assert.deepEqual(bootCounts(boots), { free: 2, onCars: 2, toRemove: 1 });
  assert.deepEqual(bootCounts(null), { free: 0, onCars: 0, toRemove: 0 });
  assert.deepEqual(freeBoots(boots).map((b) => b.label), ['Boot 1', 'Boot 10']);
});

test('stickerUrl: the pay page with the boot code', () => {
  assert.equal(stickerUrl('K7Q2M9XA'), 'https://boot-release.vercel.app/?c=K7Q2M9XA');
});

// ── the boot page ──────────────────────────────────────────────────────────
const at = (deployment) => ({ boot: BOOT, deployment });

test('bootActions: place; then take cash, waive or emergency release; then mark removed', () => {
  const acts = (d) => bootActions(d).map((a) => a.act);
  assert.deepEqual(acts(at(null)), ['place']);
  assert.deepEqual(acts(at({ status: 'unlocked' })), ['place']);
  assert.deepEqual(acts(at({ status: 'cancelled' })), ['place']);
  assert.deepEqual(bootActions(at({ status: 'active' })), [
    { act: 'cash', label: 'Take cash', kind: 'primary' },
    { act: 'waive', label: 'Release without payment', kind: 'secondary' },
    { act: 'emergency', label: 'Emergency release', kind: 'danger-ghost' },
  ]);
  assert.deepEqual(bootActions(at({ status: 'release_authorized' })), [{ act: 'removed', label: 'Mark removed', kind: 'primary' }]);
  assert.equal(bootActions(at(null))[0].label, 'Place on a car');
});

test('bootNotices: waiting for payment; released by card, cash, waiver or emergency', () => {
  assert.deepEqual(bootNotices(at({ status: 'active', fee_cents: 25000 })), [{
    tone: 'on', title: 'Waiting for payment',
    text: '$250.00 fee. The motorist pays by scanning the QR code on the boot, or pays you in cash (Take cash).',
  }]);
  const released = (dep) => bootNotices(at({ status: 'release_authorized', ...dep }))[0];
  const cash = released({ release_reason: 'cash', paid_at: '2026-11-16T20:05:00Z', paid_amount_cents: 25000, cash_received_by: 'Sam Lee', property: 'Mayfield' });
  assert.match(cash.title, /^Paid \$250\.00 cash at \d{1,2}:05 PM to Sam Lee$/);
  assert.equal(cash.text, 'Take the boot off with its key at Mayfield, then mark it removed.');
  assert.match(released({ release_reason: 'paid', paid_at: '2026-11-16T20:05:00Z', paid_amount_cents: 25000 }).title, /^Paid \$250\.00 at \d{1,2}:05 PM$/);
  assert.equal(released({ release_reason: 'waived' }).title, 'Fee waived');
  assert.equal(released({ release_reason: 'emergency' }).title, 'Emergency release');
  assert.equal(released({ release_reason: 'waived' }).text, 'Take the boot off with its key, then mark it removed.');
  assert.deepEqual(bootNotices(at(null)), []);
  assert.deepEqual(bootNotices(at({ status: 'unlocked' })), []);
});

// ── place a boot ──────────────────────────────────────────────────────────
test('stepMissing: each step names what is still needed; step 3 is a free boot and one photo', () => {
  const f = newPlacement();
  assert.deepEqual(stepMissing(f, 1, { properties: [] }), ['a property assigned to you (ask LotLogic)']);
  assert.deepEqual(stepMissing(f, 1, { properties: [{ id: 'p1' }] }), ['property']);
  assert.deepEqual(stepMissing({ ...f, property_id: 'p1' }, 1, { properties: [{ id: 'p1' }] }), []);

  assert.deepEqual(stepMissing({ ...f, plate_state: '' }, 2), ['plate', 'plate state']);
  assert.deepEqual(stepMissing({ ...f, plate: 'kmd-4821', plate_state: 'nc' }, 2), []);

  assert.equal(PLACEMENT_PHOTO.missing, 'wide photo of the boot on the car');
  assert.equal(PLACEMENT_PHOTO.label, 'Wide photo of the boot on the car');
  assert.deepEqual(stepMissing(f, 3, {}), ['boot', 'wide photo of the boot on the car']);
  const g = { ...f, boot_id: 'b1' };
  assert.deepEqual(stepMissing(g, 3, { boot: BOOT }), ['wide photo of the boot on the car']);
  assert.deepEqual(stepMissing({ ...g, photo_path: PHOTO }, 3, { boot: BOOT }), []);

  assert.deepEqual(stepMissing(f, 4), ['your full name', 'signature']);
  assert.deepEqual(stepMissing(signPlacement({ ...f, signed_name: 'Dana Reyes' }, PNG), 4), []);
});

// ── an enforcement pause (boot-portal GET /properties: paused_until per property, pauses_unknown) ──
const PAUSED = { id: 'p1', name: 'Mayfield Memorial Apartments', paused_until: '2026-11-21T23:00:00+00:00' };

test('stepMissing: a paused property does not stop the steps; the server decides at Sign and place (a pre-pause text stands)', () => {
  // spec Part 3: a car LotLogic texted the drivers to boot before the pause
  // started may still be booted (boot-portal pause_gate.ts dispatchedBeforePause).
  // This screen cannot see those texts, so it warns and lets the agent go on.
  const f = { ...newPlacement(), property_id: 'p1' };
  assert.deepEqual(stepMissing(f, 1, { properties: [PAUSED] }), []);
  const signed = signPlacement({ ...f, signed_name: 'Dana Reyes' }, PNG);
  assert.deepEqual(stepMissing(signed, 4, { properties: [PAUSED] }), []);
  // The step's own needs still count at a paused property.
  assert.deepEqual(stepMissing({ ...f, plate: '' }, 2, { properties: [PAUSED] }), ['plate']);
  assert.deepEqual(stepMissing(f, 1, { properties: [{ ...PAUSED, paused_until: null }] }), []);
  // The pauses could not be read: the server decides at Sign and place, so the agent may go on.
  assert.deepEqual(stepMissing(f, 1, { properties: [{ id: 'p1' }], pausesUnknown: true }), []);
  for (const step of [1, 2, 3, 4]) {
    assert.ok(!stepMissing(f, step, { properties: [PAUSED] }).some((w) => /paused/.test(w)), `step ${step} names no pause`);
  }
});

test('bootPauseNotice: blue "do not boot" with the pre-pause exception for a paused property, a neutral line when unknown, nothing otherwise', () => {
  assert.deepEqual(bootPauseNotice(PAUSED, false, NOW), {
    kind: 'paused', text: 'Enforcement is paused here until Sat 6:00 PM — do not boot unless LotLogic texted you this car before the pause started',
  });
  assert.deepEqual(bootPauseNotice({ id: 'p1' }, true, NOW), { kind: 'unknown', text: 'Could not check for a pause' });
  assert.equal(bootPauseNotice({ ...PAUSED, paused_until: null }, false, NOW), null);
  assert.equal(bootPauseNotice({ id: 'p1' }, false, NOW), null);   // a server before the pause: no field, no line
  assert.equal(bootPauseNotice(null, true, NOW), null);             // nothing picked yet
  // A pause further out than the week names its date.
  assert.equal(bootPauseNotice({ id: 'p1', paused_until: '2026-11-24T23:00:00+00:00' }, false, NOW).text,
    'Enforcement is paused here until Tue Nov 24, 6:00 PM — do not boot unless LotLogic texted you this car before the pause started');
});

test('signature: any edit after signing clears it; an unchanged value or the step does not', () => {
  const signed = signPlacement({ ...newPlacement('b1'), plate: 'KMD4821', signed_name: 'Dana Reyes', photo_path: PHOTO }, PNG, '2026-11-16T15:00:00Z');
  assert.equal(signed.signature, PNG);
  for (const [k, v] of [['plate', 'KMD4822'], ['plate_state', 'SC'], ['make', 'Kia'], ['model', 'Rio'], ['color', 'Red'], ['spot', 'Row 2'],
    ['notes', 'x'], ['property_id', 'p2'], ['boot_id', 'b2'], ['photo_path', 'boot-photos/new.jpg'], ['signed_name', 'Dana R']]) {
    const e = editPlacement(signed, k, v);
    assert.equal(e.signature, null, `${k} should clear the signature`);
    assert.equal(e.signed_at, null);
    assert.equal(e.resign, true);
  }
  assert.equal(editPlacement(signed, 'plate', 'KMD4821').signature, PNG);   // same value
  assert.equal(editPlacement(signed, 'step', 3).signature, PNG);            // moving between steps
  // a new boot needs a new photo: it is stored with the boot
  const moved = editPlacement({ ...signed, photo_preview: 'blob:x' }, 'boot_id', 'b2');
  assert.equal(moved.photo_path, '');
  assert.equal(moved.photo_preview, '');
  // signing again clears the "sign again" hint
  assert.equal(signPlacement(editPlacement(signed, 'plate', 'X1'), PNG).resign, false);
});

test('attestation: the sentence boot-portal writes, Charlotte time, one photo', () => {
  assert.equal(
    attestation('Dana Reyes', 'Boot 02', 'kmd 4821', 'nc', '2026-11-16T15:04:05Z'),
    'I, Dana Reyes, placed boot “Boot 02” on the vehicle with plate KMD4821 (NC) on 11/16/2026, 10:04:05 AM. The plate, photo and location I submitted are accurate.',
  );
  assert.match(attestation('', '', '', ''), /^I, \[your name\], placed boot “\[boot\]” on the vehicle with plate \[plate\] on /);
});

test('lockBody: the POST /lock fields, one photo, location carried in notes', () => {
  const f = { ...newPlacement('b1'), property_id: 'p1', plate: 'kmd-4821', plate_state: 'nc', make: 'Nissan', model: 'Altima', color: '',
    spot: 'Building C, row 2', notes: 'Hazards on', photo_path: PHOTO, photo_preview: 'blob:x', signed_name: ' Dana Reyes ' };
  assert.deepEqual(lockBody(f, 'boot-photos/x/b1/sig-1.png', { lat: 35.2, lon: -80.8, accuracy_m: 12 }), {
    boot_id: 'b1', plate_text: 'KMD4821', plate_state: 'NC', property_id: 'p1', photo_path: PHOTO,
    signature_path: 'boot-photos/x/b1/sig-1.png', signed_name: 'Dana Reyes', vehicle_make: 'Nissan', vehicle_model: 'Altima',
    vehicle_color: undefined, notes: 'Location: Building C, row 2\nHazards on', lat: 35.2, lon: -80.8, accuracy_m: 12,
  });
  assert.equal(placementNotes({ spot: ' ', notes: '' }), undefined);
});

test('small helpers', () => {
  assert.equal(normPlate(' abc-123 '), 'ABC123');
  assert.equal(esc('<b>"x"</b>'), '&lt;b&gt;&quot;x&quot;&lt;/b&gt;');
  assert.equal(initials('Dana Reyes'), 'DR');
  assert.equal(initials(''), '?');
  assert.equal(ago(null, NOW), 'never');
  assert.equal(emergencyReady({ reason: 'medical', explanation: 'x'.repeat(19) }), false);
  assert.equal(emergencyReady({ reason: 'medical', explanation: 'x'.repeat(20) }), true);
  assert.equal(emergencyReady({ reason: '', explanation: 'x'.repeat(20) }), false);
});

// ── cash paid to the agent ─────────────────────────────────────────────────
test('cash: dollars to cents and what is missing', () => {
  assert.equal(dollarsToCents('250'), 25000);
  assert.equal(dollarsToCents('$1,250.50'), 125050);
  assert.equal(dollarsToCents('250.555'), null);
  assert.equal(dollarsToCents(''), null);
  assert.deepEqual(cashMissing({ amount: '', name: '', signature: null }, 25000),
    ['the cash you took', "the motorist's printed name", "the motorist's signature"]);
  assert.deepEqual(cashMissing({ amount: '200', name: 'Jane Doe', signature: PNG }, 25000), ['the full fee ($250.00)']);
  assert.deepEqual(cashMissing({ amount: '250.00', name: 'Jane Doe', signature: PNG }, 25000), []);
});

test('cashReleaseText: word for word what _shared/release.ts writes, with its version', () => {
  assert.equal(RELEASE_VERSION, 'draft-2026-12-14');
  assert.equal(
    cashReleaseText({ name: 'Jane Doe', amountCents: 25000, plate: 'ABC1234', bootLabel: 'Boot 7', agent: 'Sam Lee', at: '2026-12-11T20:05:00Z' }),
    'I, Jane Doe, paid $250.00 in cash to Sam Lee of LotLogic on 12/11/2026, 3:05 PM to have boot “Boot 7” removed from the vehicle ' +
    'with plate ABC1234. I confirm the boot was removed in my presence and that I have inspected the vehicle and its wheel. ' +
    'I release LotLogic, its agents and the property from any claim of damage arising from the boot or its removal. ' +
    '(Release draft-2026-12-14)',
  );
  assert.match(cashReleaseText({}), /^I, \[motorist name\], paid \$0\.00 in cash to \[agent\] of LotLogic on .* boot “\[boot\]” removed from the vehicle with plate \[plate\]\./);
});

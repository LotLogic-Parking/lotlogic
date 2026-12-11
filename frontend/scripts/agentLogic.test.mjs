// Tests for frontend/src/agent/logic.js: the Enforcement Agent screen's rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ago, attestation, bootActions, bootCounts, bootNotices, bootStatus, bootSubline, cashMissing, commandOutcome, dollarsToCents,
  editPlacement, emergencyReady, esc, freeBoots, initials, lockBody, motoristReleaseText, needsPickup, newPlacement, normPlate,
  outcomeMessage, bootPauseNotice, placementNotes, RELEASE_VERSION, signPlacement, stepMissing,
} from '../src/agent/logic.js';

const NOW = Date.parse('2026-11-16T15:00:00Z');
const PNG = 'data:image/png;base64,AAAA';
// The three placement photos, stored.
const ALL_PHOTOS = {
  plate_photo_path: 'boot-photos/x/b1/plate-1.jpg', photo_path: 'boot-photos/x/b1/lock-1.jpg', scene_photo_path: 'boot-photos/x/b1/scene-1.jpg',
};

// ── status wording ─────────────────────────────────────────────────────────
test('bootStatus: placement first, then a command on its way, then fault and battery', () => {
  assert.deepEqual(bootStatus({ deployment_status: 'locking' }), { tone: 'wait', text: 'Locking' });
  assert.deepEqual(bootStatus({ deployment_status: 'active', battery_pct: 10 }), { tone: 'on', text: 'On a car' });
  assert.deepEqual(bootStatus({ deployment_status: 'release_authorized' }), { tone: 'done', text: 'Releasing' });
  assert.deepEqual(bootStatus({ state: 0, pending_status: 'queued', pending_purpose: 'fit' }), { tone: 'wait', text: 'Opening' });
  assert.deepEqual(bootStatus({ state: 1, pending_status: 'delivered', pending_purpose: 'store' }), { tone: 'wait', text: 'Closing' });
  assert.deepEqual(bootStatus({ state: 3 }), { tone: 'ready', text: 'Fault' });
  assert.deepEqual(bootStatus({ state: 0, battery_pct: 21 }), { tone: 'ready', text: 'Battery low' });
  assert.deepEqual(bootStatus({ state: 0, battery_pct: 80 }), { tone: 'grey', text: 'Closed' });
  assert.deepEqual(bootStatus({ state: 2, battery_pct: 80 }), { tone: 'grey', text: 'Open' });
  // a finished command is not "waiting"
  assert.deepEqual(bootStatus({ state: 0, battery_pct: 80, pending_status: 'done', pending_purpose: 'fit' }), { tone: 'grey', text: 'Closed' });
});

test('bootSubline: what it is doing, and when it last checked in', () => {
  assert.equal(bootSubline({ deployment_status: 'active', plate_text: 'KMD4821', last_report_at: '2026-11-16T14:57:00Z' }, NOW), 'On KMD4821 · checked in 3 min ago');
  assert.equal(bootSubline({ state: 0, stored_at: '2026-11-16T10:00:00Z', last_report_at: null }, NOW), 'In storage · checked in never');
  assert.equal(bootSubline({ state: 1, battery_pct: 12, last_report_at: '2026-11-16T12:00:00Z' }, NOW), 'Charge before use · checked in 3 h ago');
});

test('bootCounts and freeBoots', () => {
  const boots = [
    { id: 'a', label: 'Boot 10', state: 0, battery_pct: 90, online: true },
    { id: 'b', label: 'Boot 2', state: 0, deployment_status: 'active', online: true },
    { id: 'c', label: 'Boot 1', state: 3, online: false },
  ];
  assert.deepEqual(bootCounts(boots), { free: 2, onCars: 1, attention: 1 });
  assert.deepEqual(freeBoots(boots).map((b) => b.label), ['Boot 1', 'Boot 10']);
});

// ── the boot page ──────────────────────────────────────────────────────────
const closed = { boot: { state: 0, battery_pct: 80 }, deployment: null, commands: [] };

test('bootNotices: waiting for payment, paid and opening, pick up, fault, battery', () => {
  const waiting = bootNotices({ boot: { state: 0 }, deployment: { status: 'active', fee_cents: 25000 }, commands: [] });
  assert.deepEqual(waiting.map((n) => n.title), ['Waiting for payment']);
  assert.match(waiting[0].text, /\$250\.00 fee/);

  const paid = bootNotices({
    boot: { state: 0 },
    deployment: { status: 'release_authorized', paid_at: '2026-11-16T14:40:00Z', paid_amount_cents: 25000, property: 'Mayfield' },
    commands: [{ id: 'c1', cmd: 1, status: 'queued', purpose: 'release', created_at: '2026-11-16T14:40:05Z' }],
  });
  assert.equal(paid[0].spin, true);
  assert.match(paid[0].title, /^Releasing sent at /);
  assert.match(paid[0].text, /switches it on/);
  assert.match(paid[1].title, /^Paid \$250\.00 at /);

  assert.equal(bootNotices({ boot: { state: 0 }, deployment: { status: 'release_authorized', release_reason: 'waived' }, commands: [] })[0].title, 'Fee waived');

  const pickup = { boot: { state: 1, stored_at: null }, deployment: { status: 'unlocked', unlocked_at: '2026-11-16T14:50:00Z', property: 'Mayfield' }, commands: [] };
  assert.equal(needsPickup(pickup), true);
  assert.equal(bootNotices(pickup)[0].title, 'Pick up this boot');
  // closed for storage after it came off: nothing to pick up
  assert.equal(needsPickup({ ...pickup, boot: { state: 1, stored_at: '2026-11-16T14:55:00Z' } }), false);

  assert.deepEqual(bootNotices({ boot: { state: 3 }, commands: [] }).map((n) => n.title), ['Boot fault']);
  assert.deepEqual(bootNotices({ boot: { state: 0, battery_pct: 20 }, commands: [] }).map((n) => n.title), ['Battery too low (20%)']);
  assert.deepEqual(bootNotices(closed), []);
});

test('bootActions: what each state offers', () => {
  const acts = (d) => bootActions(d).map((a) => a.act);
  assert.deepEqual(acts(closed), ['place', 'open', 'emergency']);
  assert.deepEqual(acts({ ...closed, boot: { state: 1, battery_pct: 80 } }), ['place', 'store']);
  assert.equal(bootActions({ ...closed, boot: { state: 0, battery_pct: 10 } })[0].disabled, true);
  assert.deepEqual(acts({ boot: { state: 0 }, deployment: { status: 'active' }, commands: [] }), ['waive', 'emergency']);
  assert.deepEqual(acts({ boot: { state: 0 }, deployment: { status: 'release_authorized' }, commands: [] }), ['release', 'emergency']);
  assert.deepEqual(acts({ boot: { state: 1 }, deployment: { status: 'locking' }, commands: [{ cmd: 2, status: 'queued', purpose: 'place' }] }), ['cancel', 'emergency']);
  // a lock the boot already picked up cannot be cancelled
  assert.deepEqual(acts({ boot: { state: 1 }, deployment: { status: 'locking' }, commands: [{ cmd: 2, status: 'delivered', purpose: 'place' }] }), ['emergency']);
  // a released boot left open: close it first
  assert.deepEqual(acts({ boot: { state: 1 }, deployment: { status: 'unlocked', unlocked_at: '2026-11-16T14:50:00Z' }, commands: [] }), ['store', 'place']);
});

// ── waiting for a command ─────────────────────────────────────────────────
test('commandOutcome and outcomeMessage', () => {
  const d = (status, extra = {}) => ({ commands: [{ id: 'c1', status, ...extra }] });
  assert.deepEqual(commandOutcome(d('queued'), 'c1'), { state: 'waiting', delivered: false });
  assert.deepEqual(commandOutcome(d('delivered'), 'c1'), { state: 'waiting', delivered: true });
  assert.equal(commandOutcome(d('done'), 'c1').state, 'done');
  assert.equal(commandOutcome(d('expired'), 'c1').state, 'expired');
  assert.equal(commandOutcome({ commands: [] }, 'c1').state, 'done');
  assert.equal(outcomeMessage('place', { state: 'done' }).text, 'Locked.');
  assert.equal(outcomeMessage('fit', { state: 'done' }).text, 'Opened.');
  assert.match(outcomeMessage('store', { state: 'expired' }).text, /expired/);
  assert.match(outcomeMessage('fit', { state: 'failed' }).text, /problem/);
});

// ── place a boot ──────────────────────────────────────────────────────────
test('stepMissing: each step names what is still needed', () => {
  const f = newPlacement();
  assert.deepEqual(stepMissing(f, 1, { properties: [] }), ['a property assigned to you (ask LotLogic)']);
  assert.deepEqual(stepMissing(f, 1, { properties: [{ id: 'p1' }] }), ['property']);
  assert.deepEqual(stepMissing({ ...f, property_id: 'p1' }, 1, { properties: [{ id: 'p1' }] }), []);

  assert.deepEqual(stepMissing({ ...f, plate_state: '' }, 2), ['plate', 'plate state']);
  assert.deepEqual(stepMissing({ ...f, plate: 'kmd-4821', plate_state: 'nc' }, 2), []);

  const PHOTOS = ['photo of the plate', 'photo of the boot', 'wide photo of the car'];
  assert.deepEqual(stepMissing(f, 3, {}), ['boot', ...PHOTOS]);
  const g = { ...f, boot_id: 'b1' };
  assert.deepEqual(stepMissing(g, 3, { boot: { state: 0, battery_pct: 80 } }), ['open the boot', ...PHOTOS]);
  assert.deepEqual(stepMissing(g, 3, { boot: { state: 0, battery_pct: 80 }, opening: true }), ['wait for the boot to open', ...PHOTOS]);
  assert.deepEqual(stepMissing(g, 3, { boot: { state: 1, battery_pct: 20 } }), ['a boot with more battery', ...PHOTOS]);
  // each photo is asked for until it is there
  assert.deepEqual(stepMissing({ ...g, photo_path: 'boot-photos/x/b1/lock-1.jpg' }, 3, { boot: { state: 1, battery_pct: 80 } }),
    ['photo of the plate', 'wide photo of the car']);
  assert.deepEqual(stepMissing({ ...g, ...ALL_PHOTOS }, 3, { boot: { state: 1, battery_pct: 80 } }), []);

  assert.deepEqual(stepMissing(f, 4), ['your full name', 'signature']);
  assert.deepEqual(stepMissing(signPlacement({ ...f, signed_name: 'Dana Reyes' }, PNG), 4), []);
});

// ── an enforcement pause (boot-portal GET /properties: paused_until per property, pauses_unknown) ──
const PAUSED = { id: 'p1', name: 'Mayfield Memorial Apartments', paused_until: '2026-11-21T23:00:00+00:00' };

test('stepMissing: a paused property does not stop the steps; the server decides at Lock boot (a pre-pause text stands)', () => {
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
  // The pauses could not be read: the server decides at Lock boot, so the agent may go on.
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
  const signed = signPlacement({ ...newPlacement('b1'), plate: 'KMD4821', signed_name: 'Dana Reyes' }, PNG, '2026-11-16T15:00:00Z');
  assert.equal(signed.signature, PNG);
  for (const [k, v] of [['plate', 'KMD4822'], ['plate_state', 'SC'], ['color', 'Red'], ['spot', 'Row 2'], ['notes', 'x'],
    ['property_id', 'p2'], ['boot_id', 'b2'], ['photo_path', 'boot-photos/new.jpg'], ['plate_photo_path', 'boot-photos/p.jpg'],
    ['scene_photo_path', 'boot-photos/s.jpg'], ['signed_name', 'Dana R']]) {
    const e = editPlacement(signed, k, v);
    assert.equal(e.signature, null, `${k} should clear the signature`);
    assert.equal(e.resign, true);
  }
  assert.equal(editPlacement(signed, 'plate', 'KMD4821').signature, PNG);   // same value
  assert.equal(editPlacement(signed, 'step', 3).signature, PNG);            // moving between steps
  // a new boot needs new photos: they are stored with the boot
  const moved = editPlacement({ ...signed, ...ALL_PHOTOS, photo_preview: 'blob:x', scene_photo_path_preview: 'blob:y' }, 'boot_id', 'b2');
  for (const k of ['photo_path', 'photo_path_preview', 'plate_photo_path', 'plate_photo_path_preview', 'scene_photo_path', 'scene_photo_path_preview']) {
    assert.equal(moved[k], '', `${k} should be cleared`);
  }
  // signing again clears the "sign again" hint
  assert.equal(signPlacement(editPlacement(signed, 'plate', 'X1'), PNG).resign, false);
});

test('attestation: the sentence boot-portal writes, Charlotte time', () => {
  assert.equal(
    attestation('Dana Reyes', 'Boot 02', 'kmd 4821', 'nc', '2026-11-16T15:04:05Z'),
    'I, Dana Reyes, placed boot “Boot 02” on the vehicle with plate KMD4821 (NC) on 11/16/2026, 10:04:05 AM. The plate, photos and location I submitted are accurate.',
  );
  assert.match(attestation('', '', '', ''), /^I, \[your name\], placed boot “\[boot\]” on the vehicle with plate \[plate\] on /);
});

test('lockBody: the POST /lock fields, location carried in notes', () => {
  const f = { ...newPlacement('b1'), property_id: 'p1', plate: 'kmd-4821', plate_state: 'nc', make: 'Nissan', model: 'Altima', color: '',
    spot: 'Building C, row 2', notes: 'Hazards on', ...ALL_PHOTOS, signed_name: ' Dana Reyes ' };
  assert.deepEqual(lockBody(f, 'boot-photos/x/b1/sig-1.png', { lat: 35.2, lon: -80.8, accuracy_m: 12 }), {
    boot_id: 'b1', plate_text: 'KMD4821', plate_state: 'NC', property_id: 'p1', photo_path: 'boot-photos/x/b1/lock-1.jpg',
    plate_photo_path: 'boot-photos/x/b1/plate-1.jpg', scene_photo_path: 'boot-photos/x/b1/scene-1.jpg',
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
});

// ── boot_00: combination lock + sensor puck ────────────────────────────────
const PUCK = { model: 'boot_00', state: null, battery_pct: 80 };

test('boot_00 status: ready with or without a combination', () => {
  assert.deepEqual(bootStatus({ ...PUCK, combo_set: true }), { tone: 'grey', text: 'Ready' });
  assert.deepEqual(bootStatus({ ...PUCK, combo_set: false }), { tone: 'grey', text: 'Ready' });
  assert.match(bootSubline({ ...PUCK, combo_set: false }, NOW), /^Ready · no combination/);
});

test('boot_00 actions: placed and taken off by hand, never by command', () => {
  const acts = (boot, deployment = null) => bootActions({ boot, deployment, commands: [] }).map(a => a.act);
  assert.deepEqual(acts({ ...PUCK, combo_code: '482' }), ['place', 'combo']);
  assert.equal(bootActions({ boot: { ...PUCK }, commands: [] })[0].disabled, false); // no combination: still placeable
  assert.deepEqual(acts({ ...PUCK, combo_code: '482' }, { status: 'active' }), ['cash', 'waive', 'emergency']);
  assert.deepEqual(acts({ ...PUCK, combo_code: '482' }, { status: 'release_authorized' }), ['removed']);
});

test('boot_00 notices: released, tamper, no combination', () => {
  const released = bootNotices({ boot: { ...PUCK, combo_code: '1' }, deployment: { status: 'release_authorized', release_reason: 'paid', paid_at: '2026-11-16T14:00:00Z', fee_cents: 25000 }, commands: [] });
  assert.match(released[0].text, /combination/);
  assert.ok(bootNotices({ boot: { ...PUCK, combo_code: '1', tamper: true }, deployment: { status: 'active', fee_cents: 1 }, commands: [] }).some(n => n.title === 'Tamper'));
  assert.ok(bootNotices({ boot: { ...PUCK }, deployment: null, commands: [] }).some(n => n.title === 'No combination on file'));
  const noCombo = bootNotices({ boot: { ...PUCK }, deployment: { status: 'release_authorized', release_reason: 'paid', paid_at: '2026-11-16T14:00:00Z', fee_cents: 25000 }, commands: [] });
  assert.match(noCombo[0].text, /take the boot off/);
  assert.equal(needsPickup({ boot: { ...PUCK }, deployment: { status: 'unlocked' } }), false);
});

test('boot_00 step 3: no opening, and no combination needed', () => {
  const f = { ...newPlacement('b1'), ...ALL_PHOTOS };
  assert.deepEqual(stepMissing(f, 3, { boot: { ...PUCK, combo_set: true } }), []);
  assert.deepEqual(stepMissing(f, 3, { boot: { ...PUCK, combo_set: false } }), []);
});

// ── keyed: an ordinary numbered boot and its key ─────────────────────────────
const KEYED = { model: 'keyed', label: 'Boot 7', state: null, battery_pct: null, online: false, last_report_at: null };

test('keyed status and list: ready, never "checked in", never counted offline', () => {
  assert.deepEqual(bootStatus(KEYED), { tone: 'grey', text: 'Ready' });
  assert.equal(bootSubline(KEYED, NOW), 'Ready · key lock');
  assert.equal(bootSubline({ ...KEYED, deployment_status: 'active', plate_text: 'KMD4821' }, NOW), 'On KMD4821 · key lock');
  assert.deepEqual(bootCounts([KEYED, { ...KEYED, id: 'k2', deployment_status: 'active' }]), { free: 1, onCars: 1, attention: 0 });
  assert.deepEqual(freeBoots([KEYED]).map(b => b.label), ['Boot 7']);
});

test('keyed actions: place; then take cash, waive or emergency; then mark removed', () => {
  const acts = (deployment = null) => bootActions({ boot: KEYED, deployment, commands: [] }).map(a => a.act);
  assert.deepEqual(acts(), ['place']);
  assert.equal(bootActions({ boot: KEYED, commands: [] })[0].disabled, undefined); // no battery to gate on
  assert.deepEqual(acts({ status: 'active' }), ['cash', 'waive', 'emergency']);
  assert.deepEqual(acts({ status: 'release_authorized' }), ['removed']);
  assert.deepEqual(acts({ status: 'unlocked' }), ['place']);
  assert.equal(needsPickup({ boot: KEYED, deployment: { status: 'unlocked' } }), false);
});

test('keyed notices: QR or cash while on the car; released by cash names who took it', () => {
  const waiting = bootNotices({ boot: KEYED, deployment: { status: 'active', fee_cents: 25000 }, commands: [] });
  assert.match(waiting[0].text, /QR code on the boot, or pays you in cash/);
  const cash = bootNotices({
    boot: KEYED, commands: [],
    deployment: { status: 'release_authorized', release_reason: 'cash', paid_at: '2026-11-16T14:40:00Z', paid_amount_cents: 25000, cash_received_by: 'Sam Lee', property: 'Mayfield' },
  });
  assert.match(cash[0].title, /^Paid \$250\.00 cash at .* to Sam Lee$/);
  assert.equal(cash[0].text, 'Take the boot off with its key at Mayfield, then mark it removed.');
});

test('keyed step 3: nothing to open, all three photos', () => {
  const f = { ...newPlacement('b1') };
  assert.deepEqual(stepMissing(f, 3, { boot: KEYED }), ['photo of the plate', 'photo of the boot', 'wide photo of the car']);
  assert.deepEqual(stepMissing({ ...f, ...ALL_PHOTOS }, 3, { boot: KEYED }), []);
});

test('cash: dollars to cents, what is missing, and the release text boot-portal stores', () => {
  assert.equal(dollarsToCents('250'), 25000);
  assert.equal(dollarsToCents('$1,250.50'), 125050);
  assert.equal(dollarsToCents('250.555'), null);
  assert.equal(dollarsToCents(''), null);
  assert.deepEqual(cashMissing({ amount: '', name: '', signature: null }, 25000),
    ['the cash you took', "the motorist's printed name", "the motorist's signature"]);
  assert.deepEqual(cashMissing({ amount: '200', name: 'Jane Doe', signature: PNG }, 25000), ['the full fee ($250.00)']);
  assert.deepEqual(cashMissing({ amount: '250.00', name: 'Jane Doe', signature: PNG }, 25000), []);
  // word for word what boot-portal cash.ts writes (see cash.test.ts)
  const t = motoristReleaseText({ name: 'Jane Doe', amountCents: 25000, plate: 'ABC1234', bootLabel: 'Boot 7', agent: 'Sam Lee', at: '2026-12-11T20:05:00Z' });
  assert.match(t, /^I, Jane Doe, paid \$250\.00 in cash to Sam Lee of LotLogic on 12\/11\/2026, 3:05 PM to have boot “Boot 7” removed from the vehicle with plate ABC1234\./);
  assert.ok(t.endsWith(`(Release ${RELEASE_VERSION})`));
});

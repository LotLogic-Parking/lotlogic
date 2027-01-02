// Tests for frontend/src/agent/logic.js: the Enforcement Agent screen's rules. LotLogic fields keyed boots only, and
// does not register them: the record is the placement (owner, 2026-12-14).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ago, applyPlateRead, attestation, bootNo, cashMissing, cashReleaseText, cleanBootNumber, dollarsToCents, editPlacement,
  emergencyReady, esc, initials, lockBody, newPlacement, normPlate, bootPauseNotice, PAY_PAGE, placementActions, placementCounts,
  placementMissing, placementNotes, placementNotices, placementStatus, PLACEMENT_PHOTO, PLATE_PHOTO, RELEASE_VERSION, signMissing,
  signPlacement, sortPlacements, vehicleLine,
hhmmNow, removalBody, removalMissing, removalTimeIso, } from '../src/agent/logic.js';

const NOW = Date.parse('2026-11-16T15:00:00Z');
const PNG = 'data:image/png;base64,AAAA';
const PHOTO = 'boot-photos/x/b1/lock-1.jpg';
const PLATE_SHOT = 'boot-photos/x/placing/plate-1.jpg';

// ── the list (GET /placements) ──────────────────────────────────────────────
test('placementStatus: on the car, released (take it off), removed', () => {
  assert.deepEqual(placementStatus({ status: 'active' }), { tone: 'on', text: 'On the car' });
  assert.deepEqual(placementStatus({ status: 'locking' }), { tone: 'on', text: 'On the car' });
  assert.deepEqual(placementStatus({ status: 'release_authorized' }), { tone: 'done', text: 'Released, take it off' });
  assert.deepEqual(placementStatus({ status: 'unlocked' }), { tone: 'grey', text: 'Removed' });
  assert.deepEqual(placementStatus({ status: 'cancelled' }), { tone: 'grey', text: 'Cancelled' });
  assert.deepEqual(placementStatus(null), { tone: 'grey', text: 'Removed' });
});

test('placementCounts and sortPlacements: released first, then on a car, then taken off; newest first in each', () => {
  const list = [
    { id: 'off', status: 'unlocked', applied_at: '2026-11-16T14:00:00Z' },
    { id: 'on-old', status: 'active', applied_at: '2026-11-16T10:00:00Z' },
    { id: 'paid', status: 'release_authorized', applied_at: '2026-11-16T09:00:00Z' },
    { id: 'on-new', status: 'active', applied_at: '2026-11-16T12:00:00Z' },
  ];
  assert.deepEqual(placementCounts(list), { onCars: 3, toRemove: 1 });
  assert.deepEqual(placementCounts(null), { onCars: 0, toRemove: 0 });
  assert.deepEqual(sortPlacements(list).map((p) => p.id), ['paid', 'on-new', 'on-old', 'off']);
  assert.deepEqual(sortPlacements(null), []);
});

test('bootNo and cleanBootNumber: the number painted on the boot, optional', () => {
  assert.equal(bootNo('7'), 'boot No. 7');
  assert.equal(bootNo(' 07 '), 'boot No. 07');
  assert.equal(bootNo(''), '');
  assert.equal(bootNo(null), '');
  assert.equal(cleanBootNumber('  12  B '), '12 B');
  assert.equal(cleanBootNumber('x'.repeat(30)).length, 20);
});

test('PAY_PAGE: the motorist pay page the pay QR opens', () => {
  assert.equal(PAY_PAGE, 'https://boot-release.vercel.app');
});

// ── one placement (GET /placement?id=) ─────────────────────────────────────
test('placementActions: boot off, pay QR, waive or emergency release; then mark removed; nothing once off the car', () => {
  assert.deepEqual(placementActions({ status: 'active' }), [
    { act: 'bootoff', label: 'Boot off', kind: 'primary' },
    { act: 'qr', label: 'Show pay QR', kind: 'primary' },
    { act: 'tow', label: 'Dispatch tow', kind: 'primary' },
    { act: 'waive', label: 'Release without payment', kind: 'secondary' },
    { act: 'emergency', label: 'Emergency release', kind: 'danger-ghost' },
  ]);
  assert.deepEqual(placementActions({ status: 'release_authorized' }), [{ act: 'removed', label: 'Mark removed', kind: 'primary' }]);
  // once a tow is dispatched, Dispatch tow is gone and the notice says so
  const towed = { status: 'active', fee_cents: 25000, tow: { at: '2026-12-24T22:41:00Z', by: 'Dana Reyes', company: 'Advance Towing CLT' } };
  assert.equal(placementActions(towed).some((a) => a.act === 'tow'), false);
  assert.match(placementNotices(towed)[0].title, /^Tow dispatched at /);
  assert.equal(placementNotices(towed)[0].text, 'Texted to Advance Towing CLT by Dana Reyes. Waiting for them to text back to confirm. Mark it removed once the boot is off.');
  const ok = placementNotices({ ...towed, tow: { ...towed.tow, confirmed_at: '2026-12-24T22:45:00Z' } })[0];
  assert.match(ok.title, /^Tow confirmed at /);
  assert.match(ok.text, /Advance Towing CLT texted back to confirm\. ETA not sent yet\./);
  const eta = placementNotices({ ...towed, tow: { ...towed.tow, confirmed_at: '2026-12-24T22:45:00Z', eta: { minutes: 14, arrive_at: '2026-12-24T23:00:00Z' } } })[0];
  assert.match(eta.text, /Truck ETA about 14 min \(around /);
  assert.deepEqual(placementActions({ status: 'unlocked' }), []);
  assert.deepEqual(placementActions({ status: 'cancelled' }), []);
  assert.deepEqual(placementActions(null), []);
});

test('placementNotices: waiting for payment; released by card, cash, waiver or emergency', () => {
  assert.deepEqual(placementNotices({ status: 'active', fee_cents: 25000 }), [{
    tone: 'on', title: 'Waiting for payment',
    text: '$250.00 fee. The motorist pays on their phone by scanning your pay QR (Show pay QR), or pays you by card on the Square app or in cash; then tap Boot off.',
  }]);
  const released = (dep) => placementNotices({ status: 'release_authorized', ...dep })[0];
  const cash = released({ release_reason: 'cash', paid_at: '2026-11-16T20:05:00Z', paid_amount_cents: 25000, cash_received_by: 'Sam Lee', property: 'Mayfield' });
  assert.match(cash.title, /^Paid \$250\.00 cash at \d{1,2}:05 PM to Sam Lee$/);
  assert.equal(cash.text, 'Take the boot off with its key at Mayfield, then mark it removed.');
  assert.match(released({ release_reason: 'paid', paid_at: '2026-11-16T20:05:00Z', paid_amount_cents: 25000 }).title, /^Paid \$250\.00 at \d{1,2}:05 PM$/);
  assert.equal(released({ release_reason: 'waived' }).title, 'Fee waived');
  assert.equal(released({ release_reason: 'emergency' }).title, 'Emergency release');
  assert.equal(released({ release_reason: 'waived' }).text, 'Take the boot off with its key, then mark it removed.');
  assert.deepEqual(placementNotices(null), []);
  assert.deepEqual(placementNotices({ status: 'unlocked' }), []);
});

// ── boot a car ─────────────────────────────────────────────────────────────
test('placementMissing: one page, two photos; the plate is asked for once its photo is in; the boot number optional', () => {
  const f = newPlacement();
  assert.equal(f.stage, 'form');
  assert.equal('boot_id' in f, false);
  assert.deepEqual(placementMissing(f, { properties: [] }),
    ['a property assigned to you (ask LotLogic)', 'photo of the plate', 'photo of the boot on the car']);
  assert.deepEqual(placementMissing(f, { properties: [{ id: 'p1' }] }), ['property', 'photo of the plate', 'photo of the boot on the car']);
  const both = { ...f, property_id: 'p1', plate_photo_path: PLATE_SHOT, photo_path: PHOTO };
  assert.deepEqual(placementMissing(both, { properties: [{ id: 'p1' }] }), ['plate']);           // not read, not typed
  assert.deepEqual(placementMissing({ ...both, plate: 'kmd-4821', plate_state: '' }, { properties: [{ id: 'p1' }] }), ['plate state']);
  assert.deepEqual(placementMissing({ ...both, plate: 'kmd-4821' }, { properties: [{ id: 'p1' }] }), []);
  assert.equal(PLATE_PHOTO.label, 'Photo of the plate');
  assert.equal(PLACEMENT_PHOTO.label, 'Boot on the car, sticker on the window');

  assert.deepEqual(signMissing(f), ['your full name', 'signature']);
  assert.deepEqual(signMissing(signPlacement({ ...f, signed_name: 'Dana Reyes' }, PNG)), []);
});

test('applyPlateRead: the plate, state and car from the photo; what was not read is kept; the read plate remembered', () => {
  const f = { ...newPlacement(), plate_photo_path: PLATE_SHOT };
  const r = applyPlateRead(f, { plate: 'kmd4821', state: 'sc', make: 'Toyota', model: 'Camry', color: 'White' });
  assert.deepEqual([r.plate, r.plate_state, r.make, r.model, r.color, r.plate_read], ['KMD4821', 'SC', 'Toyota', 'Camry', 'White', 'KMD4821']);
  assert.equal(vehicleLine(r), 'White Toyota Camry');
  const none = applyPlateRead({ ...f, plate: 'X12' }, { plate: null, state: null, make: null, model: null, color: null });
  assert.deepEqual([none.plate, none.plate_state, none.plate_read], ['X12', 'NC', '']);
  assert.equal(applyPlateRead(f, null).plate_read, '');
  assert.equal(vehicleLine(f), '');
});

// ── an enforcement pause (boot-portal GET /properties: paused_until per property, pauses_unknown) ──
const PAUSED = { id: 'p1', name: 'Mayfield Memorial Apartments', paused_until: '2026-11-21T23:00:00+00:00' };

test('placementMissing: a paused property does not stop the page; the server decides at Sign and place (a pre-pause text stands)', () => {
  // spec Part 3: a car LotLogic texted the drivers to boot before the pause
  // started may still be booted (boot-portal pause_gate.ts dispatchedBeforePause).
  // This screen cannot see those texts, so it warns and lets the agent go on.
  const f = { ...newPlacement(), property_id: 'p1', plate: 'KMD4821', plate_photo_path: PLATE_SHOT, photo_path: PHOTO };
  assert.deepEqual(placementMissing(f, { properties: [PAUSED] }), []);
  // The page's own needs still count at a paused property.
  assert.deepEqual(placementMissing({ ...f, plate: '' }, { properties: [PAUSED] }), ['plate']);
  assert.deepEqual(placementMissing(f, { properties: [{ ...PAUSED, paused_until: null }] }), []);
  // The pauses could not be read: the server decides at Sign and place, so the agent may go on.
  assert.deepEqual(placementMissing(f, { properties: [{ id: 'p1' }], pausesUnknown: true }), []);
  assert.deepEqual(signMissing(signPlacement({ ...f, signed_name: 'Dana Reyes' }, PNG)), []);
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
  const signed = signPlacement({ ...newPlacement(), plate: 'KMD4821', signed_name: 'Dana Reyes', photo_path: PHOTO }, PNG, '2026-11-16T15:00:00Z');
  assert.equal(signed.signature, PNG);
  for (const [k, v] of [['plate', 'KMD4822'], ['plate_state', 'SC'], ['make', 'Kia'], ['model', 'Rio'], ['color', 'Red'], ['spot', 'Row 2'],
    ['notes', 'x'], ['property_id', 'p2'], ['boot_number', '9'], ['photo_path', 'boot-photos/new.jpg'], ['plate_photo_path', 'boot-photos/p.jpg'],
    ['signed_name', 'Dana R']]) {
    const e = editPlacement(signed, k, v);
    assert.equal(e.signature, null, `${k} should clear the signature`);
    assert.equal(e.signed_at, null);
    assert.equal(e.resign, true);
  }
  assert.equal(editPlacement(signed, 'plate', 'KMD4821').signature, PNG);   // same value
  assert.equal(editPlacement(signed, 'stage', 'form').signature, PNG);      // back to the photos
  // typing the boot number keeps the photo
  assert.equal(editPlacement(signed, 'boot_number', '9').photo_path, PHOTO);
  // signing again clears the "sign again" hint
  assert.equal(signPlacement(editPlacement(signed, 'plate', 'X1'), PNG).resign, false);
});

test('attestation: the sentence boot-portal writes, Charlotte time, "boot No. n" or "a boot"', () => {
  assert.equal(
    attestation('Dana Reyes', '7', 'kmd 4821', 'nc', '2026-11-16T15:04:05Z'),
    'I, Dana Reyes, placed boot No. 7 on the vehicle with plate KMD4821 (NC) on 11/16/2026, 10:04:05 AM. The plate, photo and location I submitted are accurate.',
  );
  assert.equal(
    attestation('Dana Reyes', '  ', 'KMD4821', '', '2026-11-16T15:04:05Z'),
    'I, Dana Reyes, placed a boot on the vehicle with plate KMD4821 on 11/16/2026, 10:04:05 AM. The plate, photo and location I submitted are accurate.',
  );
  assert.match(attestation('', '', '', ''), /^I, \[your name\], placed a boot on the vehicle with plate \[plate\] on /);
});

test('lockBody: the POST /lock fields, no boot id, the boot number if typed, both photos and the read plate, location carried in notes', () => {
  const f = { ...newPlacement(), boot_number: ' 7 ', property_id: 'p1', plate: 'kmd-4821', plate_state: 'nc', make: 'Nissan', model: 'Altima', color: '',
    spot: 'Building C, row 2', notes: 'Hazards on', photo_path: PHOTO, photo_preview: 'blob:x', plate_photo_path: PLATE_SHOT, plate_read: 'KMD4827',
    signed_name: ' Dana Reyes ' };
  assert.deepEqual(lockBody(f, 'boot-photos/x/b1/sig-1.png', { lat: 35.2, lon: -80.8, accuracy_m: 12 }), {
    plate_text: 'KMD4821', plate_state: 'NC', property_id: 'p1', boot_number: '7', plate_photo_path: PLATE_SHOT, plate_read: 'KMD4827', photo_path: PHOTO,
    signature_path: 'boot-photos/x/b1/sig-1.png', signed_name: 'Dana Reyes', vehicle_make: 'Nissan', vehicle_model: 'Altima',
    vehicle_color: undefined, notes: 'Location: Building C, row 2\nHazards on', lat: 35.2, lon: -80.8, accuracy_m: 12,
  });
  assert.equal(lockBody({ ...f, boot_number: '' }, 'sig').boot_number, undefined);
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
  assert.deepEqual(cashMissing({ amount: '200', name: 'Jane Doe', signature: PNG }, 25000), []); // less than the fee is fine (owner, 2026-12-29)
  assert.deepEqual(cashMissing({ amount: '250.00', name: 'Jane Doe', signature: PNG }, 25000), []);
});

test('cashReleaseText: word for word what _shared/release.ts writes, with its version', () => {
  assert.equal(RELEASE_VERSION, 'draft-2026-12-14.2');
  const tail = ' removed from the vehicle ' +
    'with plate ABC1234. I confirm the boot was removed in my presence and that I have inspected the vehicle and its wheel. ' +
    'I release LotLogic, its agents and the property from any claim of damage arising from the boot or its removal. ' +
    '(Release draft-2026-12-14.2)';
  assert.equal(
    cashReleaseText({ name: 'Jane Doe', amountCents: 25000, plate: 'ABC1234', bootNumber: '7', agent: 'Sam Lee', at: '2026-12-11T20:05:00Z' }),
    'I, Jane Doe, paid $250.00 in cash to Sam Lee of LotLogic on 12/11/2026, 3:05 PM to have boot No. 7' + tail,
  );
  assert.equal(
    cashReleaseText({ name: 'Jane Doe', amountCents: 25000, plate: 'ABC1234', bootNumber: null, agent: 'Sam Lee', at: '2026-12-11T20:05:00Z' }),
    'I, Jane Doe, paid $250.00 in cash to Sam Lee of LotLogic on 12/11/2026, 3:05 PM to have the boot' + tail,
  );
  assert.match(cashReleaseText({}), /^I, \[motorist name\], paid \$0\.00 in cash to \[agent\] of LotLogic on .* to have the boot removed from the vehicle with plate \[plate\]\./);
});

test('removal note: time, amount collected and tow dispatched are required; the note is optional', () => {
  const now = new Date(2026, 11, 24, 21, 30);
  assert.deepEqual(removalMissing({ time: '', collected: '', tow: '' }),
    ['the time the boot came off', 'how much was collected ($0 if nothing)', 'whether a tow was dispatched']);
  assert.deepEqual(removalMissing({ time: '21:10', collected: '0', tow: 'no' }), []);
  assert.equal(hhmmNow(now), '21:30');
  assert.equal(removalTimeIso('21:10', now), new Date(2026, 11, 24, 21, 10).toISOString());
  assert.equal(removalTimeIso('23:50', now), new Date(2026, 11, 23, 23, 50).toISOString()); // later than now: yesterday
  assert.equal(removalTimeIso('25:00', now), null);
  assert.deepEqual(removalBody({ time: '21:10', collected: '150', tow: 'yes', note: ' towed after ' }, now), {
    removed_at: new Date(2026, 11, 24, 21, 10).toISOString(), collected_cents: 15000, tow_dispatched: true, note: 'towed after',
  });
});

test('removal note after a tow was dispatched: was the car towed? replaces the tow question', () => {
  const now = new Date(2026, 11, 24, 21, 30);
  assert.deepEqual(removalMissing({ time: '21:10', collected: '0', towDispatched: true, towed: '' }), ['whether the car was towed']);
  assert.deepEqual(removalMissing({ time: '21:10', collected: '0', towDispatched: true, towed: 'no' }), []);
  assert.deepEqual(removalBody({ time: '21:10', collected: '250', towDispatched: true, towed: 'no', note: '' }, now), {
    removed_at: new Date(2026, 11, 24, 21, 10).toISOString(), collected_cents: 25000, note: '', towed: false,
  });
});

test('bootOffMissing / bootOffBody: card or cash, an amount above $0, then the removal note', async () => {
  const { bootOffMissing, bootOffBody } = await import('../src/agent/logic.js');
  assert.deepEqual(bootOffMissing({ method: '', collected: '', time: '16:12', tow: '' }),
    ['how they paid (card or cash)', 'how much they paid', 'whether a tow was dispatched']);
  assert.deepEqual(bootOffMissing({ method: 'cash', collected: '150', time: '16:12', tow: 'no' }), []);
  const b = bootOffBody({ method: 'card', collected: '150', time: '16:12', tow: 'no', note: '' }, new Date('2027-01-02T21:30:00Z'));
  assert.equal(b.method, 'card'); assert.equal(b.collected_cents, 15000); assert.equal(b.tow_dispatched, false);
});

test('plateVerdictView: the verdict first, with the reason', async () => {
  const { plateVerdictView, plateCheckNotes } = await import('../src/agent/logic.js');
  const base = { property: { name: 'Kingspark Flats' }, residents: [], visitors: [] };
  assert.deepEqual(plateVerdictView({ ...base, verdict: { violation: true, code: 'no_pass' } }),
    { violation: true, title: 'Violation', reason: 'No parking pass at Kingspark Flats.' });
  assert.deepEqual(plateVerdictView({ ...base, residents: [{ id: 'r1', unit: '4916' }], verdict: { violation: false, code: 'resident', resident_id: 'r1' } }),
    { violation: false, title: 'Resident', reason: 'Unit 4916. Approved parking pass.' });
  const vis = plateVerdictView({ ...base, visitors: [{ id: 'v1', host_unit: '12', valid_until: '2027-01-03T02:12:00Z' }], verdict: { violation: false, code: 'visitor', visitor_id: 'v1' } });
  assert.equal(vis.title, 'Visitor');
  assert.match(vis.reason, /^Parking pass from Unit 12 until Sat 9:12 PM\.$/);
  assert.match(plateVerdictView({ ...base, visitors: [{ id: 'v1', ended_at: '2027-01-02T20:10:00Z' }], verdict: { violation: true, code: 'visitor_ended', visitor_id: 'v1' } }).reason,
    /^Visitor parking pass ended Sat 3:10 PM\.$/);
  assert.deepEqual(plateCheckNotes({ ...base, open_boot: { boot_number: '4', property: 'Kingspark Flats' }, elsewhere: [{ kind: 'resident', property: 'The Volaire', unit: '2' }] }),
    ['Already booted (boot No. 4) at Kingspark Flats.', "Also a resident at The Volaire (Unit 2). That doesn't cover Kingspark Flats."]);
});

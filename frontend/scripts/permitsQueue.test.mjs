// The manager's approval queue (task F4) — the pure half.
//
// Everything the Passes tab decides without a DOM lives in
// `src/lib/permitsQueue.js`: which segment a row belongs to, how requests
// group by unit against the vehicle cap, which pending row is over the
// limit, the age chip against the 72-hour review window, the sentence a
// denial sends, the evidence each card asks the manager to compare, and the
// `?status=&q=` round trip. Expected values below are written out by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SEGMENTS,
  queueRows,
  segmentOf,
  canRequestTow,
  historyChip,
  leftServiceMs,
  normalizeUnit,
  normalizePlate,
  matchesSearch,
  vehicleLine,
  capOf,
  unitTally,
  overLimitKeys,
  capChip,
  reviewGroups,
  decidedRows,
  segmentCounts,
  protectionChip,
  waitingChip,
  ageChip,
  DENY_REASONS,
  denyReasonsFor,
  denyReasonText,
  decisionEmailLine,
  initialDenyReason,
  evidenceCards,
  docPath,
  missingDocs,
  readQueueQuery,
  writeQueueQuery,
  approvedPatch,
  nextPendingKey,
  actionError,
  registrationLink,
  allCaughtUpLine,
  approvedVehicleCount,
  unitLabel,
  decisionLine,
  statusTag,
  actionPath,
  serverPatch,
  patchRows,
  parseExtendHours,
  telHref,
  createDocCache,
  previewKind,
  downloadName,
  tagDateLabel,
  insuranceAddressLine,
} from '../src/lib/permitsQueue.js';

// ── Fixtures ─────────────────────────────────────────────────
// Shaped exactly like `GET /apartment/passes/permits` rows
// (`build_resident_list_sql` / `build_guest_list_sql`), every column present —
// including the four vehicle columns task B4 adds (null when no car is on file).

const NOW = Date.parse('2026-10-15T16:00:00Z');
const HOUR = 3600000;
const ago = (h) => new Date(NOW - h * HOUR).toISOString();

function longTerm(id, over = {}) {
  return {
    id,
    plate_text: 'TEST001',
    unit_number: '214',
    holder_name: 'Pat Example',
    status: 'pending',
    phone: '555-0100',
    email: 'pat@example.test',
    has_id: true,
    has_lease: true,
    has_plate: true,
    has_registration: true,
    has_vehicle_photo: false,
    vehicle: null,
    vehicle_make: null,
    vehicle_model: null,
    vehicle_color: null,
    created_at: ago(1),
    reviewed_at: null,
    ...over,
  };
}

function shortTerm(id, over = {}) {
  return {
    id,
    plate_text: 'TEST900',
    host_unit: '214',
    visitor_name: 'Sam Sample',
    status: 'pending',
    valid_from: null,
    valid_until: null,
    is_temp_tag: false,
    tag_expiration: null,
    tag_expired: false,
    phone: '555-0199',
    email: 'sam@example.test',
    has_id: true,
    has_plate: true,
    vehicle: null,
    vehicle_make: null,
    vehicle_model: null,
    vehicle_color: null,
    created_at: ago(1),
    reviewed_at: null,
    ...over,
  };
}

const rowsOf = (residents = [], guests = []) => queueRows({ residents, guests });
const keys = (rows) => rows.map(r => r.key);

// ── Rows and segments ────────────────────────────────────────

test('every row keeps its status and gets a kind and a key; rejected rows are no longer dropped', () => {
  const rows = rowsOf(
    [
      longTerm('r1', { status: 'pending' }),
      longTerm('r2', { status: 'approved' }),
      longTerm('r3', { status: 'rejected' }),
      longTerm('r4', { status: 'void' }),
    ],
    [
      shortTerm('g1', { status: 'pending' }),
      shortTerm('g2', { status: 'active' }),
      shortTerm('g3', { status: 'rejected' }),
      shortTerm('g4', { status: 'expired' }),
    ],
  );
  assert.deepEqual(keys(rows), [
    'resident:r1', 'resident:r2', 'resident:r3', 'resident:r4',
    'guest:g1', 'guest:g2', 'guest:g3', 'guest:g4',
  ]);
  assert.deepEqual(rows.map(r => segmentOf(r, NOW)), [
    'pending', 'approved', 'denied', 'history',
    'pending', 'approved', 'denied', 'history',
  ]);
  assert.equal(rows[0].plate_text, 'TEST001', 'the server columns ride along untouched');
});

test('a payload missing one list is an empty list, not a crash', () => {
  assert.deepEqual(queueRows({ residents: [longTerm('r1')] }).length, 1);
  assert.deepEqual(queueRows(null), []);
});

test('statuses that are not decisions are History, never one of the three review segments', () => {
  for (const status of ['revoked', 'cancelled', 'towed', 'void', 'voided', 'expired']) {
    assert.equal(segmentOf(rowsOf([], [shortTerm('g', { status })])[0], NOW), 'history', status);
  }
  assert.equal(segmentOf(rowsOf([longTerm('r', { status: 'void' })])[0], NOW), 'history');
  assert.equal(segmentOf(rowsOf([longTerm('r', { status: 'bogus' })])[0], NOW), null, 'an unknown status is still nowhere');
  assert.deepEqual(SEGMENTS.map(s => s.id), ['pending', 'approved', 'denied', 'history']);
});

test('a live short-term pass is Approved until its end, then History — by the clock it is given', () => {
  const [live] = rowsOf([], [shortTerm('g', { status: 'active', reviewed_at: ago(3), valid_until: new Date(NOW + HOUR).toISOString() })]);
  assert.equal(segmentOf(live, NOW), 'approved');
  assert.equal(segmentOf(live, NOW + HOUR), 'history', 'at valid_until it has ended');
  assert.equal(segmentOf(live, NOW + 2 * HOUR), 'history');
  const [noEnd] = rowsOf([], [shortTerm('g', { status: 'active', valid_until: null })]);
  assert.equal(segmentOf(noEnd, NOW), 'approved', 'no end on file: still approved');
  const [longApproved] = rowsOf([longTerm('r', { status: 'approved' })]);
  assert.equal(segmentOf(longApproved, NOW + 9999 * HOUR), 'approved', 'a long-term pass has no end');
});

// ── Normalisation and search ─────────────────────────────────

test('units and plates normalise to upper-case letters and digits', () => {
  assert.equal(normalizeUnit(' #214 '), '214');
  assert.equal(normalizeUnit('Apt 214'), 'APT214');
  assert.equal(normalizeUnit('b-12'), 'B12');
  assert.equal(normalizeUnit(null), '');
  assert.equal(normalizePlate('abc 1234'), 'ABC1234');
  assert.equal(normalizePlate('ABC-1234'), 'ABC1234');
});

test('search matches a normalised plate or unit', () => {
  const [row] = rowsOf([longTerm('r1', { plate_text: 'ABC1234', unit_number: '#214' })]);
  assert.equal(matchesSearch(row, 'abc 12'), true, 'plate, spacing and case ignored');
  assert.equal(matchesSearch(row, 'XYZ'), false);
  assert.equal(matchesSearch(row, '214'), true, 'unit, punctuation ignored');
  assert.equal(matchesSearch(row, 'unit 9'), false);
  assert.equal(matchesSearch(row, ''), true, 'an empty search keeps every row');
  assert.equal(matchesSearch(row, '#'), true, 'a search that normalises to nothing keeps every row');
});

test('a short-term row is searched by the unit it is visiting', () => {
  const [row] = rowsOf([], [shortTerm('g1', { host_unit: '330' })]);
  assert.equal(matchesSearch(row, '330'), true);
});

// ── The vehicle line (task F5b) ──────────────────────────────
// Task B4 puts `vehicle` (the display string) and `vehicle_make` /
// `vehicle_model` / `vehicle_color` on every row. A request made before that
// carries at most the free-text `vehicle_description`.

test('the vehicle line is the server\'s display string when it sent one', () => {
  const [row] = rowsOf([longTerm('v1', {
    vehicle: 'white Honda Civic',
    vehicle_color: 'black',
    vehicle_make: 'Ford',
    vehicle_model: 'F-150',
    vehicle_description: 'Blue Kia Soul',
  })]);
  assert.equal(vehicleLine(row), 'white Honda Civic', 'the display string beats the three fields and the old description');
});

test('without a display string the line joins color, make and model, the color in lower case', () => {
  const [typed] = rowsOf([longTerm('v1', { vehicle_color: 'White', vehicle_make: 'Honda', vehicle_model: 'Civic' })]);
  assert.equal(vehicleLine(typed), 'white Honda Civic');
  const [spaced] = rowsOf([longTerm('v2', { vehicle_color: ' beige ', vehicle_make: ' Land Rover ', vehicle_model: ' Defender 90 ' })]);
  assert.equal(vehicleLine(spaced), 'beige Land Rover Defender 90', 'make and model keep their typing; stray spaces go');
  for (const blank of ['', '   ', null, undefined]) {
    const [row] = rowsOf([longTerm('v3', { vehicle: blank, vehicle_color: 'gray', vehicle_make: 'Subaru', vehicle_model: 'Outback' })]);
    assert.equal(vehicleLine(row), 'gray Subaru Outback', `a blank display string (${JSON.stringify(blank)}) counts as none`);
  }
});

test('the three fields beat the free-text description, and a field left blank is skipped', () => {
  const [all] = rowsOf([longTerm('v1', {
    vehicle_color: 'red', vehicle_make: 'Kia', vehicle_model: 'Soul', vehicle_description: 'Blue Honda Civic',
  })]);
  assert.equal(vehicleLine(all), 'red Kia Soul');
  const [noColor] = rowsOf([longTerm('v2', { vehicle_color: '', vehicle_make: 'Kia', vehicle_model: 'Soul' })]);
  assert.equal(vehicleLine(noColor), 'Kia Soul');
  const [colorOnly] = rowsOf([longTerm('v3', { vehicle_color: 'Green' })]);
  assert.equal(vehicleLine(colorOnly), 'green');
});

test('a request made before the three fields existed shows the description it was typed with', () => {
  const [old] = rowsOf([longTerm('v1', { vehicle_description: '  Blue Honda Civic ' })]);
  assert.equal(vehicleLine(old), 'Blue Honda Civic', 'as typed, trimmed');
  const [blanks] = rowsOf([longTerm('v2', { vehicle_description: 'Blue Honda Civic', vehicle_make: null, vehicle_model: '', vehicle_color: '  ' })]);
  assert.equal(vehicleLine(blanks), 'Blue Honda Civic', 'blank fields do not hide it');
});

test('no vehicle data is an empty line, never "undefined" or "null"', () => {
  assert.equal(vehicleLine(rowsOf([longTerm('v1')])[0]), '');
  assert.equal(vehicleLine(rowsOf([longTerm('v2', { vehicle: '', vehicle_description: '   ' })])[0]), '');
  const beforeB4 = { id: 'v3', kind: 'resident', key: 'resident:v3', plate_text: 'TEST001' };
  assert.equal(vehicleLine(beforeB4), '', 'a payload from a backend without the columns');
  assert.equal(vehicleLine({}), '');
  assert.equal(vehicleLine(null), '');
  assert.equal(vehicleLine(undefined), '');
});

test('a short-term request carries the same vehicle fields', () => {
  const [row] = rowsOf([], [shortTerm('g1', { vehicle_color: 'Silver', vehicle_make: 'Toyota', vehicle_model: 'Camry' })]);
  assert.equal(vehicleLine(row), 'silver Toyota Camry');
});

test('search finds a request by its car: color, make or model, in any case', () => {
  const [row] = rowsOf([longTerm('s1', { plate_text: 'ABC1234', unit_number: '214', vehicle: 'white Honda Civic' })]);
  for (const q of ['white', 'WHITE', 'honda', 'Honda', 'civic', 'hon']) {
    assert.equal(matchesSearch(row, q), true, q);
  }
  for (const q of ['black', 'toyota', 'accord']) {
    assert.equal(matchesSearch(row, q), false, q);
  }
});

test('search takes the car in words: "white civic" finds a white Honda Civic, in either order', () => {
  const [row] = rowsOf([longTerm('s1', { vehicle: 'white Honda Civic' })]);
  for (const q of ['white civic', 'civic white', 'white honda civic', ' Honda   Civic ']) {
    assert.equal(matchesSearch(row, q), true, q);
  }
  for (const q of ['white accord', 'black civic', 'white civic 2020']) {
    assert.equal(matchesSearch(row, q), false, `${q} (every word has to be in the car)`);
  }
  const [benz] = rowsOf([longTerm('s2', { vehicle_color: 'Black', vehicle_make: 'Mercedes-Benz', vehicle_model: 'C 300' })]);
  for (const q of ['mercedes benz', 'mercedesbenz', 'black c300', 'c-300']) {
    assert.equal(matchesSearch(benz, q), true, q);
  }
});

test('search reads the car from the three fields, or the old description, when no display string came', () => {
  const [fields] = rowsOf([longTerm('s1', { vehicle_color: 'Silver', vehicle_make: 'Toyota', vehicle_model: 'Camry' })]);
  assert.equal(matchesSearch(fields, 'silver camry'), true);
  assert.equal(matchesSearch(fields, 'toyota'), true);
  const [old] = rowsOf([longTerm('s2', { vehicle_description: 'Blue Kia Soul' })]);
  assert.equal(matchesSearch(old, 'kia soul'), true);
  assert.equal(matchesSearch(old, 'blue'), true);
  assert.equal(matchesSearch(old, 'honda'), false);
});

test('a request with no car on file is not found by a car word, and plate and unit search work as before', () => {
  const [bare] = rowsOf([longTerm('s1', { plate_text: 'ABC1234', unit_number: '#214' })]);
  assert.equal(matchesSearch(bare, 'honda'), false);
  assert.equal(matchesSearch(bare, 'white'), false);
  assert.equal(matchesSearch(bare, 'abc 12'), true);
  assert.equal(matchesSearch(bare, '214'), true);
  const [withCar] = rowsOf([longTerm('s2', { plate_text: 'ABC1234', unit_number: '#214', vehicle: 'white Honda Civic' })]);
  assert.equal(matchesSearch(withCar, 'abc 12'), true, 'the car does not hide the plate');
  assert.equal(matchesSearch(withCar, '214'), true, 'or the unit');
  assert.equal(matchesSearch(withCar, 'XYZ'), false);
});

test('the queue lists, groups and counts only the requests whose car matches the search', () => {
  const rows = rowsOf([
    longTerm('a', { plate_text: 'TEST0A', unit_number: '101', vehicle: 'white Honda Civic', created_at: ago(5) }),
    longTerm('b', { plate_text: 'TEST0B', unit_number: '102', vehicle_color: 'Black', vehicle_make: 'Ford', vehicle_model: 'F-150', created_at: ago(4) }),
    longTerm('c', { plate_text: 'TEST0C', unit_number: '103', created_at: ago(3) }),
    longTerm('d', { plate_text: 'TEST0D', unit_number: '104', status: 'approved', vehicle: 'white Toyota Camry', created_at: ago(9), reviewed_at: ago(2) }),
    longTerm('e', { plate_text: 'TEST0E', unit_number: '105', status: 'rejected', vehicle: 'red Honda Accord', created_at: ago(8), reviewed_at: ago(2) }),
  ]);
  const listed = (q) => reviewGroups(rows, { q }).flatMap(g => g.rows).map(r => r.key);
  assert.deepEqual(listed('honda'), ['resident:a']);
  assert.deepEqual(listed('f-150'), ['resident:b'], 'the three fields count');
  assert.deepEqual(listed('red'), [], 'a denied request is not in Needs review');
  assert.deepEqual(keys(decidedRows(rows, 'approved', 'white')), ['resident:d']);
  assert.deepEqual(keys(decidedRows(rows, 'denied', 'honda accord')), ['resident:e']);
  assert.deepEqual(segmentCounts(rows, 'white'), { pending: 1, approved: 1, denied: 0, history: 0 });
  assert.deepEqual(segmentCounts(rows, 'honda'), { pending: 1, approved: 0, denied: 1, history: 0 });
  assert.deepEqual(segmentCounts(rows), { pending: 3, approved: 1, denied: 1, history: 0 });
});

// ── The vehicle cap ──────────────────────────────────────────

test('the cap comes from the property row; anything outside 1..10 means no cap', () => {
  assert.equal(capOf({ max_vehicles_per_unit: 2 }), 2);
  assert.equal(capOf({ max_vehicles_per_unit: '2' }), 2);
  assert.equal(capOf({ max_vehicles_per_unit: null }), null);
  assert.equal(capOf({ max_vehicles_per_unit: 0 }), null);
  assert.equal(capOf({}), null);
  assert.equal(capOf(null), null);
});

test('a unit tally counts approved and pending long-term passes only, across typing variants', () => {
  const rows = rowsOf(
    [
      longTerm('a', { status: 'approved', unit_number: '214' }),
      longTerm('b', { status: 'pending', unit_number: '#214' }),
      longTerm('c', { status: 'rejected', unit_number: '214' }),
      longTerm('d', { status: 'void', unit_number: '214' }),
      longTerm('e', { status: 'pending', unit_number: '215' }),
    ],
    [shortTerm('g', { status: 'pending', host_unit: '214' })],
  );
  assert.deepEqual(unitTally(rows, '214'), { approved: 1, pending: 1 });
  assert.deepEqual(unitTally(rows, '215'), { approved: 0, pending: 1 });
  assert.deepEqual(unitTally(rows, ''), { approved: 0, pending: 0 }, 'no unit, no tally');
});

test('no cap configured: nothing is ever over the limit', () => {
  const rows = rowsOf([1, 2, 3, 4, 5].map(n => longTerm(`p${n}`, { created_at: ago(n) })));
  assert.equal(overLimitKeys(rows, null).size, 0);
});

test('cap 2 with one approved and two pending: the newest pending request is over', () => {
  const rows = rowsOf([
    longTerm('ok', { status: 'approved', created_at: ago(200) }),
    longTerm('older', { created_at: ago(30) }),
    longTerm('newer', { created_at: ago(2) }),
  ]);
  assert.deepEqual([...overLimitKeys(rows, 2)], ['resident:newer']);
});

test('cap 2 with two approved: every pending request in the unit is over', () => {
  const rows = rowsOf([
    longTerm('a1', { status: 'approved' }),
    longTerm('a2', { status: 'approved' }),
    longTerm('p1', { created_at: ago(5) }),
    longTerm('p2', { created_at: ago(4) }),
  ]);
  assert.deepEqual([...overLimitKeys(rows, 2)].sort(), ['resident:p1', 'resident:p2']);
});

test('cap 1 with two pending: the oldest keeps the slot, the newest is over', () => {
  const rows = rowsOf([
    longTerm('first', { created_at: ago(10) }),
    longTerm('second', { created_at: ago(9) }),
  ]);
  assert.deepEqual([...overLimitKeys(rows, 1)], ['resident:second']);
});

test('short-term passes never count toward the cap and are never tagged over it', () => {
  const rows = rowsOf(
    [longTerm('a', { status: 'approved' }), longTerm('p', { created_at: ago(3) })],
    [1, 2, 3].map(n => shortTerm(`g${n}`, { host_unit: '214', created_at: ago(n) })),
  );
  assert.equal(overLimitKeys(rows, 2).size, 0);
  assert.equal(overLimitKeys(rows, 1).has('resident:p'), true, 'the long-term row still counts against cap 1');
  assert.equal([...overLimitKeys(rows, 1)].some(k => k.startsWith('guest:')), false);
});

test('"#214" and "214 " are the same unit for the cap', () => {
  const rows = rowsOf([
    longTerm('a', { status: 'approved', unit_number: '214' }),
    longTerm('b', { status: 'approved', unit_number: '#214' }),
    longTerm('p', { unit_number: '214 ' }),
  ]);
  assert.deepEqual([...overLimitKeys(rows, 2)], ['resident:p']);
});

test('requests with no unit are never over the limit', () => {
  const rows = rowsOf([1, 2, 3].map(n => longTerm(`n${n}`, { unit_number: '', created_at: ago(n) })));
  assert.equal(overLimitKeys(rows, 2).size, 0);
});

test('the cap chip reads "n of cap vehicles" and says the limit when it is passed', () => {
  assert.deepEqual(capChip({ approved: 1, pending: 1 }, 2), { text: '2 of 2 vehicles · 1 approved, 1 pending', over: false });
  assert.deepEqual(capChip({ approved: 0, pending: 1 }, 2), { text: '1 of 2 vehicles · 1 pending', over: false });
  assert.deepEqual(capChip({ approved: 2, pending: 1 }, 2), { text: '3 vehicles, limit 2 · 2 approved, 1 pending', over: true });
  assert.deepEqual(capChip({ approved: 1, pending: 1 }, null), { text: '2 vehicles · 1 approved, 1 pending', over: false });
  assert.deepEqual(capChip({ approved: 0, pending: 1 }, null), { text: '1 vehicle · 1 pending', over: false });
});

// ── Grouping and order ───────────────────────────────────────

function groupFixture() {
  return rowsOf(
    [
      longTerm('a', { unit_number: '214', plate_text: 'TEST0A', created_at: ago(10) }),
      longTerm('b', { unit_number: '#214', plate_text: 'TEST0B', created_at: ago(40) }),
      longTerm('c', { unit_number: '101', status: 'approved', created_at: ago(500) }),
      longTerm('d', { unit_number: '330', plate_text: 'TEST0D', created_at: ago(60) }),
      longTerm('e', { unit_number: '214', status: 'approved', created_at: ago(400) }),
    ],
    [shortTerm('g', { host_unit: '101', plate_text: 'TEST0G', created_at: ago(5) })],
  );
}

test('needs review groups by unit, oldest request first across and within groups', () => {
  const groups = reviewGroups(groupFixture(), { cap: 2 });
  assert.deepEqual(groups.map(g => g.key), ['330', '214', '101']);
  assert.deepEqual(groups.map(g => keys(g.rows)), [
    ['resident:d'],
    ['resident:b', 'resident:a'],
    ['guest:g'],
  ]);
});

test('a group is labelled with the unit as first typed and lists the other spellings', () => {
  const unit214 = reviewGroups(groupFixture(), { cap: 2 })[1];
  assert.equal(unit214.label, 'Unit #214');
  assert.deepEqual(unit214.variants, ['214']);
});

test('the group chip counts the unit\'s approved passes too, not only what is on screen', () => {
  const [unit330, unit214, unit101] = reviewGroups(groupFixture(), { cap: 2 });
  assert.deepEqual(unit214.chip, { text: '3 vehicles, limit 2 · 1 approved, 2 pending', over: true });
  assert.deepEqual(unit330.chip, { text: '1 of 2 vehicles · 1 pending', over: false });
  assert.equal(unit101.chip, null, 'a group with only a short-term request has no cap chip');
});

test('a search narrows the rows but never the cap math', () => {
  const groups = reviewGroups(groupFixture(), { cap: 2, q: 'test0a' });
  assert.deepEqual(groups.map(g => keys(g.rows)), [['resident:a']]);
  assert.deepEqual(groups[0].chip, { text: '3 vehicles, limit 2 · 1 approved, 2 pending', over: true });
});

test('requests without a unit share one "No unit given" group with no chip', () => {
  const groups = reviewGroups(rowsOf([longTerm('x', { unit_number: '  ' })]), { cap: 2 });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, 'No unit given');
  assert.equal(groups[0].chip, null);
});

test('approved lists long-term approved and live short-term passes, latest decision first', () => {
  const rows = rowsOf(
    [
      longTerm('old', { status: 'approved', reviewed_at: ago(48) }),
      longTerm('new', { status: 'approved', reviewed_at: ago(1) }),
      longTerm('legacy', { status: 'approved', reviewed_at: null, created_at: ago(30) }),
      longTerm('wait', { status: 'pending' }),
      longTerm('no', { status: 'rejected', reviewed_at: ago(2) }),
    ],
    [
      shortTerm('live', { status: 'active', reviewed_at: ago(3) }),
      shortTerm('gone', { status: 'expired', reviewed_at: ago(3) }),
    ],
  );
  assert.deepEqual(keys(decidedRows(rows, 'approved')), ['resident:new', 'guest:live', 'resident:legacy', 'resident:old']);
  assert.deepEqual(keys(decidedRows(rows, 'denied')), ['resident:no']);
  assert.deepEqual(keys(decidedRows(rows, 'approved', 'live')), [], 'search applies (no plate or unit says LIVE)');
});

test('segment counts follow the search', () => {
  const rows = groupFixture();
  assert.deepEqual(segmentCounts(rows), { pending: 4, approved: 2, denied: 0, history: 0 });
  assert.deepEqual(segmentCounts(rows, '214'), { pending: 2, approved: 1, denied: 0, history: 0 });
});

// ── The 72-hour review window ────────────────────────────────

test('age chip at 3 h, 30 h and 80 h after submission', () => {
  assert.deepEqual(protectionChip(ago(3), NOW), { tone: 'green', text: '2d 21h left' });
  assert.deepEqual(protectionChip(ago(30), NOW), { tone: 'green', text: '1d 18h left' });
  assert.deepEqual(protectionChip(ago(80), NOW), { tone: 'red', text: 'Protection ended 8h ago — still needs a decision' });
});

test('age chip turns amber at 24 hours left and counts hours, then minutes', () => {
  assert.deepEqual(protectionChip(ago(47.5), NOW), { tone: 'green', text: '1d left' });
  assert.deepEqual(protectionChip(ago(48), NOW), { tone: 'amber', text: '24h left' });
  assert.deepEqual(protectionChip(ago(50), NOW), { tone: 'amber', text: '22h left' });
  assert.deepEqual(protectionChip(ago(69), NOW), { tone: 'amber', text: '3h left' });
  assert.deepEqual(protectionChip(ago(71.5), NOW), { tone: 'amber', text: '30m left' });
});

test('age chip past the window says how long ago protection ended', () => {
  assert.deepEqual(protectionChip(ago(72), NOW), { tone: 'red', text: 'Protection ended just now — still needs a decision' });
  assert.deepEqual(protectionChip(ago(72.5), NOW), { tone: 'red', text: 'Protection ended 30m ago — still needs a decision' });
  assert.deepEqual(protectionChip(ago(100), NOW), { tone: 'red', text: 'Protection ended 1d 4h ago — still needs a decision' });
});

test('an unreadable timestamp has no chip; a clock-skewed future one reads the full window', () => {
  assert.equal(protectionChip(null, NOW), null);
  assert.equal(protectionChip('not a date', NOW), null);
  assert.deepEqual(protectionChip(new Date(NOW + 5 * 60000).toISOString(), NOW), { tone: 'green', text: '3d left' });
});

test('a short-term request is not protected, so its chip only says how long it has waited', () => {
  assert.deepEqual(waitingChip(ago(3), NOW), { tone: 'neutral', text: 'Waiting 3h' });
  assert.deepEqual(waitingChip(ago(30), NOW), { tone: 'neutral', text: 'Waiting 1d 6h' });
  assert.deepEqual(waitingChip(ago(1 / 3), NOW), { tone: 'neutral', text: 'Waiting 20m' });
  assert.deepEqual(waitingChip(ago(0.005), NOW), { tone: 'neutral', text: 'Just now' });
});

test('ageChip picks the window for long-term rows, the wait for short-term rows, nothing once decided', () => {
  const [lt, decided] = rowsOf([longTerm('p', { created_at: ago(80) }), longTerm('a', { status: 'approved' })]);
  const [st] = rowsOf([], [shortTerm('g', { created_at: ago(80) })]);
  assert.equal(ageChip(lt, NOW).tone, 'red');
  assert.deepEqual(ageChip(st, NOW), { tone: 'neutral', text: 'Waiting 3d 8h' });
  assert.equal(ageChip(decided, NOW), null);
});

// ── Denial reasons ───────────────────────────────────────────

test('the deny sheet offers the seven reasons in the agreed order', () => {
  assert.deepEqual(DENY_REASONS.map(r => r.label), [
    'A document is missing',
    'A document is unreadable or cut off',
    "The name on the documents doesn't match the lease",
    "The plate in the photo doesn't match the plate entered",
    "You're not listed as a leaseholder for this unit",
    'This unit already has the maximum number of vehicles',
    'Other (explain)',
  ]);
});

test('each reason sends one calm sentence, without the period the email adds', () => {
  const sent = Object.fromEntries(DENY_REASONS.map(r => [r.id, denyReasonText(r.id, '', { cap: 2 })]));
  assert.deepEqual(sent, {
    document_missing: 'A required document was missing from your request — please send it again with every document attached',
    document_unreadable: 'One of your documents was hard to read or cut off — please send your request again with a clear photo of the whole document',
    name_mismatch: "The name on your documents doesn't match the lease — please send your request again with documents in a leaseholder's name",
    plate_mismatch: "The plate in your photo doesn't match the plate number you entered — please check the number and send your request again",
    not_leaseholder: "You're not listed as a leaseholder for this unit, so a long-term parking pass isn't available — you can still ask for a short-term parking pass",
    over_cap: 'This unit has already reached its limit of 2 vehicles — ask the office if one of them should be removed',
    other: null,
  });
});

test('proof of insurance: an address reason after the name reason, only where insurance applies', () => {
  const base = DENY_REASONS.map(r => r.id);
  assert.ok(!base.includes('address_mismatch'), 'not in the seven');
  const longTerm = { kind: 'resident', has_insurance: false };
  assert.deepEqual(denyReasonsFor(longTerm).map(r => r.id), base, 'a property without the rule: the seven');
  assert.deepEqual(denyReasonsFor(null).map(r => r.id), base);
  const withIt = ['document_missing', 'document_unreadable', 'name_mismatch', 'address_mismatch', 'plate_mismatch',
    'not_leaseholder', 'over_cap', 'other'];
  assert.deepEqual(denyReasonsFor(longTerm, { requireInsurance: true }).map(r => r.id), withIt);
  assert.deepEqual(denyReasonsFor({ ...longTerm, has_insurance: true }).map(r => r.id), withIt, 'one came anyway');
  assert.equal(denyReasonsFor(longTerm, { requireInsurance: true })[3].label, "The proof of insurance doesn't show the address here");
  assert.equal(denyReasonText('address_mismatch'),
    "Your proof of insurance doesn't show your address at this property — please send your request again with an insurance declarations page or insurance card that lists your name and your address here");
  assert.doesNotMatch(denyReasonText('address_mismatch'), /\.$/, 'the email adds the period');
});

test('the over-limit sentence drops the number when no cap is configured', () => {
  assert.equal(
    denyReasonText('over_cap', '', { cap: null }),
    'This unit has already reached its vehicle limit — ask the office if one of them should be removed',
  );
});

test('"Other" sends what the manager wrote, tidied, and needs at least two characters', () => {
  assert.equal(denyReasonText('other', ' x '), null);
  assert.equal(denyReasonText('other', 'a.'), null, 'the period the email adds does not count');
  assert.equal(denyReasonText('other', 'ok'), 'ok');
  assert.equal(denyReasonText('other', '  Parked in the\n fire lane twice.  '), 'Parked in the fire lane twice');
  assert.equal(denyReasonText('other', 'x'.repeat(600)).length, 500);
});

test('an unknown or missing reason sends nothing', () => {
  assert.equal(denyReasonText('nope'), null);
  assert.equal(denyReasonText(null), null);
});

test('the preview is the email\'s own sentence', () => {
  assert.equal(
    decisionEmailLine({ propertyName: 'Example Commons', reason: 'Something was missing' }),
    'Your parking registration at Example Commons was not approved: Something was missing. If you have questions, please reply to this email.',
  );
  assert.equal(
    decisionEmailLine({ propertyName: '', reason: 'Something was missing' }),
    'Your parking registration was not approved: Something was missing. If you have questions, please reply to this email.',
  );
});

test('the deny sheet opens on "over limit" from the over-limit button, on "missing" when a document is', () => {
  const [full] = rowsOf([longTerm('f')]);
  const [noLease] = rowsOf([longTerm('n', { has_lease: false })]);
  assert.equal(initialDenyReason(full, { viaOverLimit: true }), 'over_cap');
  assert.equal(initialDenyReason(noLease, {}), 'document_missing');
  assert.equal(initialDenyReason(full, {}), null);
});

// ── Evidence ─────────────────────────────────────────────────

test('a long-term request shows five documents in order, each with what it should prove', () => {
  const [row] = rowsOf([longTerm('r1', { plate_text: 'ABC1234', holder_name: 'Jane Example', unit_number: '214', has_registration: false, has_vehicle_photo: true })]);
  assert.deepEqual(evidenceCards(row), [
    { which: 'plate', title: 'Plate photo', short: 'Plate', present: true, should: ['Should show ABC1234'] },
    { which: 'vehicle', title: 'Vehicle photo', short: 'Car', present: true, should: ['Should show ABC1234'] },
    { which: 'registration', title: 'Registration', short: 'Registration', present: false, should: ['Should show ABC1234', "Should be in a leaseholder's name"] },
    { which: 'id', title: 'Photo ID', short: 'ID', present: true, should: ['Should name Jane Example'] },
    { which: 'lease', title: 'Lease', short: 'Lease', present: true, should: ['Should name Jane Example and unit 214'] },
  ]);
});

test('a short-term request has a plate photo and a photo ID only', () => {
  const [row] = rowsOf([], [shortTerm('g1', { plate_text: 'XYZ987', visitor_name: '', has_id: false })]);
  assert.deepEqual(evidenceCards(row), [
    { which: 'plate', title: 'Plate photo', short: 'Plate', present: true, should: ['Should show XYZ987'] },
    { which: 'id', title: 'Photo ID', short: 'ID', present: false, should: ['Should name the person on this request'] },
  ]);
});

test('each document streams from the scoped docs proxy', () => {
  const [lt] = rowsOf([longTerm('7f1c2b9e-0000-4000-8000-000000000001')]);
  const [st] = rowsOf([], [shortTerm('7f1c2b9e-0000-4000-8000-000000000002')]);
  assert.equal(docPath(lt, 'registration'), '/apartment/docs/resident/7f1c2b9e-0000-4000-8000-000000000001/registration');
  assert.equal(docPath(lt, 'vehicle'), '/apartment/docs/resident/7f1c2b9e-0000-4000-8000-000000000001/vehicle');
  assert.equal(docPath(st, 'plate'), '/apartment/docs/guest/7f1c2b9e-0000-4000-8000-000000000002/plate');
});

test('missing documents are the expected ones a row lacks; registration only where the property asks for it', () => {
  const [lt] = rowsOf([longTerm('m', { has_lease: false, has_registration: false })]);
  const [st] = rowsOf([], [shortTerm('s', { has_id: false })]);
  assert.deepEqual(missingDocs(lt, { requireRegistration: true }), ['registration', 'lease']);
  assert.deepEqual(missingDocs(lt, { requireRegistration: false }), ['lease']);
  assert.deepEqual(missingDocs(st, {}), ['id']);
});

test('the vehicle photo is optional: never missing, never a reason to deny', () => {
  const [noCar] = rowsOf([longTerm('c', { has_vehicle_photo: false })]);
  assert.equal(evidenceCards(noCar).find(c => c.which === 'vehicle').present, false, 'still shown, as Not provided');
  assert.deepEqual(missingDocs(noCar, { requireRegistration: true }), []);
  assert.equal(initialDenyReason(noCar, {}), null);
  const [legacy] = rowsOf([{ ...longTerm('l'), has_vehicle_photo: undefined }]);
  assert.equal(evidenceCards(legacy).find(c => c.which === 'vehicle').present, false, 'a list without the column reads as not provided');
});

test('the plate photo card also names the car the photo should show, when the request names one', () => {
  const [row] = rowsOf([longTerm('r1', {
    plate_text: 'ABC1234', holder_name: 'Jane Example', unit_number: '214', has_registration: false, has_vehicle_photo: true,
    vehicle: 'white Honda Civic',
  })]);
  assert.deepEqual(evidenceCards(row), [
    { which: 'plate', title: 'Plate photo', short: 'Plate', present: true, should: ['Should show ABC1234', 'white Honda Civic'] },
    { which: 'vehicle', title: 'Vehicle photo', short: 'Car', present: true, should: ['Should show ABC1234'] },
    { which: 'registration', title: 'Registration', short: 'Registration', present: false, should: ['Should show ABC1234', "Should be in a leaseholder's name"] },
    { which: 'id', title: 'Photo ID', short: 'ID', present: true, should: ['Should name Jane Example'] },
    { which: 'lease', title: 'Lease', short: 'Lease', present: true, should: ['Should name Jane Example and unit 214'] },
  ]);
  const [fields] = rowsOf([longTerm('r2', { plate_text: 'ABC1234', vehicle_color: 'Gray', vehicle_make: 'Subaru', vehicle_model: 'Outback' })]);
  assert.deepEqual(evidenceCards(fields)[0].should, ['Should show ABC1234', 'gray Subaru Outback']);
  const [short] = rowsOf([], [shortTerm('g1', { plate_text: 'XYZ987', vehicle_description: 'Blue Kia Soul' })]);
  assert.deepEqual(evidenceCards(short)[0].should, ['Should show XYZ987', 'Blue Kia Soul']);
  const [none] = rowsOf([longTerm('r3', { plate_text: 'ABC1234' })]);
  assert.deepEqual(evidenceCards(none)[0].should, ['Should show ABC1234'], 'no car named, no extra line');
});

// ── URL state ────────────────────────────────────────────────

test('the queue reads its segment and search from the query, defaulting to Needs review', () => {
  assert.deepEqual(readQueueQuery(''), { status: 'pending', q: '' });
  assert.deepEqual(readQueueQuery('?status=denied&q=214'), { status: 'denied', q: '214' });
  assert.deepEqual(readQueueQuery('?status=bogus&q=%20%20ab%20'), { status: 'pending', q: 'ab' });
  assert.equal(readQueueQuery(`?q=${'9'.repeat(80)}`).q.length, 40);
});

test('writing the query keeps every other parameter and leaves defaults out', () => {
  assert.equal(writeQueueQuery('?property=p1&section=log', { status: 'pending', q: '' }), '?property=p1&section=log');
  assert.equal(writeQueueQuery('?property=p1&status=denied&q=old', { status: 'approved', q: 'ABC 12' }), '?property=p1&status=approved&q=ABC+12');
  assert.equal(writeQueueQuery('', { status: 'pending', q: '   ' }), '');
});

test('the query round-trips', () => {
  for (const state of [
    { status: 'pending', q: '' },
    { status: 'approved', q: 'ABC 12' },
    { status: 'denied', q: '#214' },
  ]) {
    assert.deepEqual(readQueueQuery(writeQueueQuery('?property=p1', state)), state);
  }
});

// ── Decisions ────────────────────────────────────────────────

test('an optimistic approval moves a long-term row to approved and a short-term row to active', () => {
  const [lt] = rowsOf([longTerm('r')]);
  const [st] = rowsOf([], [shortTerm('g')]);
  assert.deepEqual(approvedPatch(lt, '2026-10-15T16:00:00.000Z'), { status: 'approved', reviewed_at: '2026-10-15T16:00:00.000Z' });
  assert.deepEqual(approvedPatch(st, '2026-10-15T16:00:00.000Z'), { status: 'active', reviewed_at: '2026-10-15T16:00:00.000Z' });
});

test('"Next request" is the next row in queue order, never the one just decided', () => {
  const rows = groupFixture();
  assert.equal(nextPendingKey(rows, { cap: 2 }), 'resident:d');
  assert.equal(nextPendingKey(rows, { cap: 2, after: 'resident:d' }), 'resident:b');
  assert.equal(nextPendingKey(rows, { cap: 2, q: '101' }), 'guest:g');
  assert.equal(nextPendingKey(rowsOf([longTerm('x', { status: 'approved' })]), {}), null);
});

test('a failed action says what happened and whether the list is being refreshed', () => {
  assert.deepEqual(actionError(new TypeError('Failed to fetch'), 'approve'), {
    text: "Couldn't approve — check the connection and try again.", refresh: false,
  });
  assert.deepEqual(actionError(Object.assign(new Error('Pass is approved and cannot be reviewed'), { status: 409 }), 'approve'), {
    text: 'This request was already updated elsewhere — refreshing the list.', refresh: true,
  });
  assert.deepEqual(actionError(Object.assign(new Error('Pass not found'), { status: 404 }), 'void'), {
    text: 'This request is no longer on file — refreshing the list.', refresh: true,
  });
  assert.deepEqual(actionError(Object.assign(new Error('Server error (500)'), { status: 500 }), 'deny'), {
    text: "Couldn't deny. Try again.", refresh: false,
  });
  assert.deepEqual(actionError(Object.assign(new Error('expired'), { status: 401 }), 'approve'), {
    text: 'Your session ended. Sign in again to continue.', refresh: false,
  });
});

// ── Empty state and copy helpers ─────────────────────────────

test('the registration link is the apartment flow with the long-term role', () => {
  assert.equal(registrationLink('https://example.test', 'fort-mill-townhomes-i'), 'https://example.test/apt/fort-mill-townhomes-i?role=resident');
  assert.equal(registrationLink('https://example.test', 'a b'), 'https://example.test/apt/a%20b?role=resident');
  assert.equal(registrationLink('https://example.test', null), null);
});

test('all caught up names the approved vehicles and the property', () => {
  const rows = rowsOf(
    [longTerm('a', { status: 'approved' }), longTerm('b', { status: 'approved' }), longTerm('c', { status: 'rejected' })],
    [shortTerm('g', { status: 'active' })],
  );
  assert.equal(approvedVehicleCount(rows), 2, 'long-term passes only');
  assert.equal(allCaughtUpLine(41, 'Example Commons'), 'All caught up. 41 vehicles approved at Example Commons.');
  assert.equal(allCaughtUpLine(1, 'Example Commons'), 'All caught up. 1 vehicle approved at Example Commons.');
  assert.equal(allCaughtUpLine(0, ''), 'All caught up. 0 vehicles approved at this property.');
});

test('a unit label adds "Unit" unless a unit word was typed already', () => {
  assert.equal(unitLabel('214'), 'Unit 214');
  assert.equal(unitLabel('#214'), 'Unit #214');
  assert.equal(unitLabel('Apt 214'), 'Apt 214');
  assert.equal(unitLabel('unit 9'), 'unit 9');
  assert.equal(unitLabel(''), 'No unit given');
});

test('the decision line gives times only, in Eastern time', () => {
  const [approved, denied, pending, voided] = rowsOf([
    longTerm('a', { status: 'approved', reviewed_at: '2026-10-15T13:02:00Z' }),
    longTerm('d', { status: 'rejected', reviewed_at: '2026-10-14T19:10:00Z' }),
    longTerm('p', { status: 'pending', created_at: '2026-10-13T12:00:00Z' }),
    longTerm('v', { status: 'void', reviewed_at: '2026-10-15T20:30:00Z' }),
  ]);
  const [live] = rowsOf([], [shortTerm('g', { status: 'active', reviewed_at: '2026-10-15T13:02:00Z', valid_until: '2026-10-15T20:30:00Z' })]);
  assert.equal(decisionLine(approved), 'Approved Thu Oct 15, 9:02 AM ET');
  assert.equal(decisionLine(denied), 'Denied Wed Oct 14, 3:10 PM ET');
  assert.equal(decisionLine(pending), 'Submitted Tue Oct 13, 8:00 AM ET');
  assert.equal(decisionLine(voided), 'Voided Thu Oct 15, 4:30 PM ET');
  assert.equal(decisionLine(live), 'Ends Thu Oct 15, 4:30 PM ET');
  assert.equal(decisionLine({ ...approved, reviewed_at: null }), 'Approved');
});

test('the status tag always carries a word', () => {
  const rows = rowsOf(
    [longTerm('p'), longTerm('a', { status: 'approved' }), longTerm('d', { status: 'rejected' }), longTerm('v', { status: 'void' })],
    [shortTerm('g', { status: 'active' }), shortTerm('x', { status: 'expired' })],
  );
  assert.deepEqual(rows.map(statusTag), [
    { tone: 'amber', text: 'Needs review' },
    { tone: 'green', text: 'Approved' },
    { tone: 'red', text: 'Denied' },
    { tone: 'neutral', text: 'Voided' },
    { tone: 'green', text: 'Approved' },
    { tone: 'neutral', text: 'Ended' },
  ]);
});

// ── Wiring helpers the page uses ─────────────────────────────

test('each decision posts to its own route for the row\'s table', () => {
  const [lt] = rowsOf([longTerm('11111111-1111-4111-8111-111111111111')]);
  const [st] = rowsOf([], [shortTerm('22222222-2222-4222-8222-222222222222')]);
  assert.equal(actionPath(lt, 'approve'), '/apartment/passes/resident/11111111-1111-4111-8111-111111111111/approve');
  assert.equal(actionPath(lt, 'reject'), '/apartment/passes/resident/11111111-1111-4111-8111-111111111111/reject');
  assert.equal(actionPath(st, 'void'), '/apartment/passes/guest/22222222-2222-4222-8222-222222222222/void');
  assert.equal(actionPath(st, 'extend'), '/apartment/passes/guest/22222222-2222-4222-8222-222222222222/extend');
});

test('a server answer patches only the decision columns, never the reviewer', () => {
  assert.deepEqual(
    serverPatch({ id: 'x', status: 'active', valid_from: 'A', valid_until: 'B', reviewed_by: 'office@example.test', reviewed_at: 'C' }),
    { status: 'active', valid_from: 'A', valid_until: 'B', reviewed_at: 'C' },
  );
  assert.deepEqual(serverPatch({ status: 'rejected', reject_reason: 'R', reviewed_at: 'C' }), { status: 'rejected', reject_reason: 'R', reviewed_at: 'C' });
  assert.deepEqual(serverPatch(null), {});
});

test('patching a row replaces only that row', () => {
  const rows = rowsOf([longTerm('a'), longTerm('b')]);
  const next = patchRows(rows, 'resident:b', { status: 'approved' });
  assert.equal(next[1].status, 'approved');
  assert.equal(next[1].plate_text, 'TEST001', 'the rest of the row is kept');
  assert.equal(next[0], rows[0], 'other rows keep their identity');
  assert.equal(rows[1].status, 'pending', 'the input is not mutated');
  assert.equal(patchRows(rows, 'resident:none', { status: 'void' }), rows, 'an unknown key changes nothing');
});

test('Extend takes a whole number of hours from 1 to 72', () => {
  assert.equal(parseExtendHours('24'), 24);
  assert.equal(parseExtendHours(' 5 '), 5);
  assert.equal(parseExtendHours('1'), 1);
  assert.equal(parseExtendHours('72'), 72);
  for (const bad of ['0', '73', '1.5', 'abc', '', '-3', null]) assert.equal(parseExtendHours(bad), null, String(bad));
});

test('a phone number becomes a dialable tel: link', () => {
  assert.equal(telHref('(555) 010-0100'), 'tel:5550100100');
  assert.equal(telHref('+1 555 010 0100'), 'tel:+15550100100');
  assert.equal(telHref(''), null);
  assert.equal(telHref('call me'), null);
});

// ── Documents in the browser ─────────────────────────────────

function countingFetcher(fail = new Set()) {
  const calls = [];
  const fetcher = (path) => {
    calls.push(path);
    return fail.has(path) ? Promise.reject(new Error(`nope ${path}`)) : Promise.resolve(`blob:${path}`);
  };
  return { calls, fetcher };
}

test('the thumbnail and the detail card share one fetch per document', async () => {
  const { calls, fetcher } = countingFetcher();
  const cache = createDocCache(fetcher, 10);
  const [a, b] = [cache.get('/d/1/plate'), cache.get('/d/1/plate')];
  assert.equal(await a, 'blob:/d/1/plate');
  assert.equal(await b, 'blob:/d/1/plate');
  assert.deepEqual(calls, ['/d/1/plate']);
});

test('a failed document fetch is forgotten, so Try again fetches it again', async () => {
  const fail = new Set(['/d/2/id']);
  const { calls, fetcher } = countingFetcher(fail);
  const cache = createDocCache(fetcher, 10);
  await assert.rejects(cache.get('/d/2/id'), /nope/);
  fail.clear();
  assert.equal(await cache.get('/d/2/id'), 'blob:/d/2/id');
  assert.deepEqual(calls, ['/d/2/id', '/d/2/id']);
});

test('the cache keeps the most recently used documents and drops the oldest past its limit', async () => {
  const { calls, fetcher } = countingFetcher();
  const cache = createDocCache(fetcher, 2);
  await cache.get('A');
  await cache.get('B');
  await cache.get('A');       // A is now the most recent
  await cache.get('C');       // evicts B
  await cache.get('A');       // still cached
  await cache.get('B');       // fetched again
  assert.deepEqual(calls, ['A', 'B', 'C', 'B']);
});

test('what a document can be previewed as, from the type the proxy served', () => {
  assert.equal(previewKind('application/pdf'), 'pdf');
  assert.equal(previewKind('image/jpeg'), 'image');
  assert.equal(previewKind('image/heic'), 'image', 'the browser decides: Safari renders it, Chrome errors to the fallback');
  assert.equal(previewKind('application/octet-stream'), 'none');
  assert.equal(previewKind(''), 'none');
  assert.equal(previewKind(undefined), 'none');
});

test('a downloaded document is named for what it is, with the right extension', () => {
  const [row] = rowsOf([longTerm('r', { plate_text: 'ABC 1234' })]);
  assert.equal(downloadName(row, 'plate', 'image/heic'), 'plate-ABC1234.heic');
  assert.equal(downloadName(row, 'registration', 'application/pdf'), 'registration-ABC1234.pdf');
  assert.equal(downloadName(row, 'id', 'application/octet-stream'), 'id-ABC1234');
});

test('a temp tag date is a calendar day, the same in every time zone', () => {
  assert.equal(tagDateLabel('2026-10-20'), 'Oct 20');
  assert.equal(tagDateLabel('2026-01-01'), 'Jan 1');
  assert.equal(tagDateLabel(''), '');
  assert.equal(tagDateLabel('soon'), 'soon', 'anything unparseable is shown as stored');
  assert.equal(tagDateLabel('2026-13-01'), '2026-13-01', 'an impossible month is shown as stored, not rolled into January');
  assert.equal(tagDateLabel('2026-12-31'), 'Dec 31');
});


test('F8: a property without the lease requirement shows "not required", not a missing lease', () => {
  const [none] = rowsOf([longTerm('n', { has_lease: false, has_registration: true })]);
  const [sent] = rowsOf([longTerm('s', { has_lease: true })]);
  const lease = (row, opts) => evidenceCards(row, opts).find(c => c.which === 'lease');
  assert.equal(lease(none, { requireLease: false }).notRequired, true);
  assert.equal(lease(none).notRequired, undefined, 'default: the lease is asked for');
  assert.equal(lease(none, { requireLease: true }).notRequired, undefined);
  assert.equal(lease(sent, { requireLease: false }).notRequired, undefined, 'a lease that came anyway is shown');
  assert.deepEqual(missingDocs(none, { requireLease: false }), []);
  assert.deepEqual(missingDocs(none, {}), ['lease']);
  assert.equal(initialDenyReason(none, { requireLease: false }), null);
  assert.equal(initialDenyReason(none, {}), 'document_missing');
});

// ── History ──────────────────────────────────────────────────

function historyFixture() {
  return rowsOf(
    [
      longTerm('ok', { status: 'approved', reviewed_at: ago(48) }),
      longTerm('wait', { status: 'pending' }),
      longTerm('no', { status: 'rejected', reviewed_at: ago(2) }),
      longTerm('v', { status: 'void', reviewed_at: ago(5) }),
    ],
    [
      shortTerm('live', { status: 'active', reviewed_at: ago(3), valid_until: new Date(NOW + 2 * HOUR).toISOString() }),
      shortTerm('over', { status: 'active', reviewed_at: ago(30), valid_until: ago(1) }),
      shortTerm('x', { status: 'expired', reviewed_at: ago(40), valid_until: ago(10) }),
      shortTerm('c', { status: 'cancelled', reviewed_at: ago(2), valid_until: ago(1) }),
      shortTerm('t', { status: 'towed', reviewed_at: null, valid_until: ago(20) }),
      shortTerm('g', { status: 'rejected', reviewed_at: ago(1) }),
    ],
  );
}

test('segment counts include History, and the three review segments keep their counts', () => {
  const rows = historyFixture();
  assert.deepEqual(segmentCounts(rows, '', NOW), { pending: 1, approved: 2, denied: 2, history: 5 });
  // Two hours later the live pass has ended: Approved loses one, History gains it.
  assert.deepEqual(segmentCounts(rows, '', NOW + 2 * HOUR), { pending: 1, approved: 1, denied: 2, history: 6 });
  assert.deepEqual(segmentCounts(rows, 'TEST900', NOW), { pending: 0, approved: 1, denied: 1, history: 4 }, 'the search applies');
});

test('History lists newest-departed first: the end of an expired pass, the review stamp of a voided one', () => {
  const rows = historyFixture();
  assert.deepEqual(keys(decidedRows(rows, 'history', '', NOW)), ['guest:over', 'guest:c', 'resident:v', 'guest:x', 'guest:t']);
  assert.deepEqual(keys(decidedRows(rows, 'history', '', NOW + 2 * HOUR)), ['guest:live', 'guest:over', 'guest:c', 'resident:v', 'guest:x', 'guest:t']);
  assert.deepEqual(keys(decidedRows(rows, 'approved', '', NOW)), ['guest:live', 'resident:ok'], 'Approved is unchanged');
  assert.deepEqual(keys(decidedRows(rows, 'denied', '', NOW)), ['guest:g', 'resident:no'], 'a denied request is never History');
  assert.deepEqual(keys(decidedRows(rows, 'history', '214', NOW)).length, 5, 'the search applies');
});

test('the moment a pass left service: valid_until for an ended short-term pass, else the review stamp', () => {
  const rows = historyFixture();
  const by = Object.fromEntries(rows.map(r => [r.key, r]));
  assert.equal(leftServiceMs(by['guest:x']), Date.parse(ago(10)));
  assert.equal(leftServiceMs(by['guest:over']), Date.parse(ago(1)));
  assert.equal(leftServiceMs(by['resident:v']), Date.parse(ago(5)));
  assert.equal(leftServiceMs(by['guest:t']), Date.parse(ago(20)), 'no review stamp: the end of the pass');
  assert.equal(leftServiceMs({ kind: 'guest', status: 'towed', created_at: ago(7) }), Date.parse(ago(7)), 'last resort: when it was filed');
});

test('the History chip says why and when, in Eastern time', () => {
  const [expired] = rowsOf([], [shortTerm('x', { status: 'expired', valid_until: '2026-11-06T20:10:00Z' })]);
  const [ended] = rowsOf([], [shortTerm('e', { status: 'active', valid_until: '2026-11-06T20:10:00Z' })]);
  const [voided] = rowsOf([longTerm('v', { status: 'void', reviewed_at: '2026-11-05T23:30:00Z' })]);
  const [towed] = rowsOf([], [shortTerm('t', { status: 'towed', reviewed_at: '2026-11-04T15:00:00Z' })]);
  const later = Date.parse('2026-11-07T00:00:00Z');
  assert.deepEqual(historyChip(expired, later), { tone: 'neutral', text: 'Expired Nov 6, 3:10 PM' });
  assert.deepEqual(historyChip(ended, later), { tone: 'neutral', text: 'Expired Nov 6, 3:10 PM' });
  assert.deepEqual(historyChip(voided, later), { tone: 'neutral', text: 'Voided Nov 5' });
  assert.deepEqual(historyChip(towed, later), { tone: 'neutral', text: 'Towed Nov 4' });
  assert.equal(historyChip(ended, Date.parse('2026-11-06T20:00:00Z')), null, 'still live: no History chip');
  const [denied] = rowsOf([longTerm('d', { status: 'rejected', reviewed_at: '2026-11-05T23:30:00Z' })]);
  assert.equal(historyChip(denied, later), null, 'Denied is not History');
  assert.equal(statusTag(ended, later).text, 'Ended', 'the status tag follows the clock');
  assert.equal(statusTag(ended, Date.parse('2026-11-06T20:00:00Z')).text, 'Approved');
});

test('Request tow is offered on a short-term pass that is Approved or History, a long-term one only in History', () => {
  const rows = historyFixture();
  const by = Object.fromEntries(rows.map(r => [r.key, r]));
  assert.equal(canRequestTow(by['guest:live'], NOW), true, 'approved short-term');
  assert.equal(canRequestTow(by['guest:over'], NOW), true, 'ended short-term');
  assert.equal(canRequestTow(by['guest:x'], NOW), true, 'expired short-term');
  assert.equal(canRequestTow(by['resident:v'], NOW), true, 'voided long-term');
  assert.equal(canRequestTow(by['resident:ok'], NOW), false, 'approved long-term: no');
  assert.equal(canRequestTow(by['resident:wait'], NOW), false, 'pending: no');
  assert.equal(canRequestTow(by['resident:no'], NOW), false, 'denied: no');
  assert.equal(canRequestTow(by['guest:g'], NOW), false, 'denied short-term: no');
  assert.equal(canRequestTow(rowsOf([], [shortTerm('p')])[0], NOW), false, 'pending short-term: no');
});

// ── Time left and the Approved order (build plan F2) ─────────
import {
  UNIT_HISTORY_EMPTY,
  historyEntryLine,
  historyKindLabel,
  historyStatusTag,
  historyWhenLine,
  timeLeftMs,
  unitHistoryRows,
} from '../src/lib/permitsQueue.js';

const inHours = (h) => new Date(NOW + h * HOUR).toISOString();

test('timeLeftMs: a live short-term pass only, measured from the clock', () => {
  const [lt, live, noEnd, ended, waiting] = rowsOf(
    [longTerm('lt', { status: 'approved' })],
    [
      shortTerm('live', { status: 'active', valid_until: inHours(2) }),
      shortTerm('noend', { status: 'active', valid_until: null }),
      shortTerm('ended', { status: 'active', valid_until: ago(1) }),
      shortTerm('wait', { status: 'pending', valid_until: inHours(5) }),
    ],
  );
  assert.equal(timeLeftMs(live, NOW), 2 * HOUR);
  assert.equal(timeLeftMs(lt, NOW), null, 'a long-term pass has no end');
  assert.equal(timeLeftMs(noEnd, NOW), null);
  assert.equal(timeLeftMs(ended, NOW), null, 'past its end it is History, not Approved');
  assert.equal(timeLeftMs(waiting, NOW), null, 'still waiting: not Approved');
});

test('approved: short-term passes first, soonest to lapse at the top, then long-term by latest decision', () => {
  const rows = rowsOf(
    [
      longTerm('old', { status: 'approved', reviewed_at: ago(48) }),
      longTerm('new', { status: 'approved', reviewed_at: ago(1) }),
    ],
    [
      shortTerm('later', { status: 'active', reviewed_at: ago(1), valid_until: inHours(20) }),
      shortTerm('soon', { status: 'active', reviewed_at: ago(10), valid_until: inHours(1) }),
      shortTerm('noend', { status: 'active', reviewed_at: ago(2), valid_until: null }),
      shortTerm('gone', { status: 'active', reviewed_at: ago(2), valid_until: ago(1) }),
    ],
  );
  // A short-term pass with no end has nothing to lapse: it sorts with the long-term rows, by decision.
  assert.deepEqual(keys(decidedRows(rows, 'approved', '', NOW)), ['guest:soon', 'guest:later', 'resident:new', 'guest:noend', 'resident:old']);
  assert.deepEqual(keys(decidedRows(rows, 'history', '', NOW)), ['guest:gone']);
});

test('unit history: newest first, without the request being read', () => {
  const payload = { entries: [
    { id: 'a', kind: 'temporary', status: 'expired', plate: 'ABC1234', name: 'Pat Example', unit: '214', created_at: ago(100), valid_until: ago(76) },
    { id: 'me', kind: 'permanent', status: 'pending', plate: 'XYZ789', unit: '214', created_at: ago(1) },
    { id: 'b', kind: 'permanent', status: 'rejected', plate: 'XYZ789', unit: '214', created_at: ago(500), reject_reason: 'No lease on file' },
  ] };
  assert.deepEqual(unitHistoryRows(payload, { excludeId: 'me' }).map(e => e.id), ['a', 'b']);
  assert.deepEqual(unitHistoryRows(payload).map(e => e.id), ['me', 'a', 'b']);
  assert.deepEqual(unitHistoryRows(null), []);
  assert.deepEqual(unitHistoryRows({ entries: [null] }), []);
});

test('unit history lines read Long-term / Short-term, the plate and the name when the payload has one', () => {
  const entry = { id: 'a', kind: 'temporary', status: 'expired', plate: 'ABC1234', name: 'Pat Example', created_at: '2026-10-08T01:14:00Z', valid_until: '2026-10-09T01:14:00Z' };
  assert.equal(historyEntryLine(entry), 'Short-term pass · ABC1234 · Pat Example');
  assert.equal(historyEntryLine({ kind: 'permanent', plate: 'XYZ789' }), 'Long-term pass · XYZ789', 'a partner payload has no name');
  assert.equal(historyKindLabel({ kind: 'resident' }), 'Long-term pass');
  assert.equal(historyKindLabel({ kind: 'guest' }), 'Short-term pass');
  assert.equal(historyWhenLine(entry), 'Filed Wed Oct 7, 9:14 PM ET · ended Thu Oct 8, 9:14 PM ET');
  assert.equal(historyWhenLine({ created_at: '2026-10-08T01:14:00Z' }), 'Filed Wed Oct 7, 9:14 PM ET');
  assert.equal(historyWhenLine({}), '');
  assert.deepEqual(historyStatusTag('active'), { tone: 'green', text: 'Approved' });
  assert.deepEqual(historyStatusTag('rejected'), { tone: 'red', text: 'Denied' });
  assert.deepEqual(historyStatusTag('expired'), { tone: 'neutral', text: 'Ended' });
  assert.deepEqual(historyStatusTag('???'), { tone: 'neutral', text: 'Unknown status' });
  assert.equal(UNIT_HISTORY_EMPTY, 'No earlier parking passes at this unit.');
});

// ── Pending-only mode (office Today, plan Task 4) ─────────────
import { queueStateFor, pendingOldestFirst, submittedShort, attentionChip } from '../src/lib/permitsQueue.js';

test('queueStateFor: pending-only ignores and never writes ?status=&q=', () => {
  assert.deepEqual(queueStateFor({ pendingOnly: true, search: '?status=approved&q=abc' }), { segment: 'pending', q: '', syncUrl: false });
  assert.deepEqual(queueStateFor({ pendingOnly: false, search: '?status=approved&q=abc' }), { segment: 'approved', q: 'abc', syncUrl: true });
  // The full queue reads the URL exactly as readQueueQuery does.
  const r = readQueueQuery('?status=denied&q=214');
  assert.deepEqual(queueStateFor({ search: '?status=denied&q=214' }), { segment: r.status, q: r.q, syncUrl: true });
});

test('queueStateFor: an embedded queue opens on its segment and leaves the URL alone', () => {
  assert.deepEqual(queueStateFor({ segment: 'approved', search: '?status=history&q=abc' }), { segment: 'approved', q: '', syncUrl: false });
  // An unknown segment is ignored: the URL decides, as before.
  assert.deepEqual(queueStateFor({ segment: 'nope', search: '?status=history' }).syncUrl, true);
});

test('pendingOldestFirst: only what waits for a decision, the longest wait first', () => {
  const rows = queueRows({
    residents: [
      { id: 'a', status: 'pending', created_at: '2026-11-16T18:00:00Z' },
      { id: 'b', status: 'approved', created_at: '2026-11-10T18:00:00Z' },
      { id: 'c', status: 'pending', created_at: '2026-11-15T23:05:00Z' },
    ],
    guests: [{ id: 'd', status: 'pending', created_at: '2026-11-16T12:00:00Z' }],
  });
  assert.deepEqual(pendingOldestFirst(rows, Date.parse('2026-11-16T19:30:00Z')).map(r => r.id), ['c', 'd', 'a']);
  assert.deepEqual(pendingOldestFirst(null), []);
});

test('submittedShort: today / yesterday with the time, else the day, in Charlotte', () => {
  const now = Date.parse('2026-11-16T19:30:00Z'); // Mon 2:30 PM ET
  assert.equal(submittedShort('2026-11-16T14:12:00Z', now), 'today 9:12 AM');
  assert.equal(submittedShort('2026-11-15T23:05:00Z', now), 'yesterday 6:05 PM');
  // 11:30 PM on Sunday in Charlotte is Monday in UTC: still yesterday.
  assert.equal(submittedShort('2026-11-16T04:30:00Z', now), 'yesterday 11:30 PM');
  assert.equal(submittedShort('2026-11-09T15:00:00Z', now), 'Mon Nov 9');
  assert.equal(submittedShort('bad', now), '');
});

test('attentionChip: the review window shows only once it needs attention', () => {
  const now = Date.parse('2026-11-16T19:30:00Z');
  const long = (hoursAgo) => queueRows({ residents: [{ id: 'x', status: 'pending', created_at: new Date(now - hoursAgo * 3600000).toISOString() }] })[0];
  assert.equal(attentionChip(long(2), now), null);                     // 70 h left: nothing to say
  assert.deepEqual(attentionChip(long(60), now), { tone: 'amber', text: '12h left' });
  assert.equal(attentionChip(long(80), now).tone, 'red');
  const guest = queueRows({ guests: [{ id: 'g', status: 'pending', created_at: new Date(now - 3600000).toISOString() }] })[0];
  assert.equal(attentionChip(guest, now), null);
});

test('submittedShort: just after midnight, two days ago is not "yesterday"', () => {
  const now = Date.parse('2026-11-17T05:30:00Z'); // Tue 12:30 AM ET
  assert.equal(submittedShort('2026-11-16T04:00:00Z', now), 'Sun Nov 15');    // Sun 11 PM ET
  assert.equal(submittedShort('2026-11-16T06:00:00Z', now), 'yesterday 1:00 AM');
  // Across the fall-back Sunday (2026-11-01, 25 hours long).
  assert.equal(submittedShort('2026-11-01T04:30:00Z', Date.parse('2026-11-02T05:30:00Z')), 'yesterday 12:30 AM');
});


// ── Proof of insurance (properties.require_insurance, 2026-11-30) ─────────

test('proof of insurance: a sixth card where the property asks for it, naming the person and the address here', () => {
  const [row] = rowsOf([longTerm('i1', { holder_name: 'Jane Example', unit_number: '214', has_insurance: true })]);
  const cards = evidenceCards(row, { requireInsurance: true, propertyAddress: '1901 West Blvd, Charlotte, NC 28208' });
  assert.deepEqual(cards.map(c => c.which), ['plate', 'vehicle', 'registration', 'id', 'lease', 'insurance']);
  assert.deepEqual(cards[5], {
    which: 'insurance', title: 'Proof of insurance', short: 'Insurance', present: true,
    should: ['Should name Jane Example', 'Should show 1901 West Blvd, Charlotte, NC 28208, unit 214'],
  });
  assert.equal(docPath(row, 'insurance'), '/apartment/docs/resident/i1/insurance');
});

test('proof of insurance: no card where the property does not ask for it, unless one came anyway', () => {
  const [none] = rowsOf([longTerm('i2')]);
  assert.ok(!evidenceCards(none).some(c => c.which === 'insurance'));
  assert.ok(!evidenceCards(none, { requireInsurance: false }).some(c => c.which === 'insurance'));
  const [came] = rowsOf([longTerm('i3', { has_insurance: true })]);
  assert.equal(evidenceCards(came).find(c => c.which === 'insurance').present, true);
  const [st] = rowsOf([], [shortTerm('g', { has_insurance: true })]);
  assert.deepEqual(evidenceCards(st, { requireInsurance: true }).map(c => c.which), ['plate', 'id'], 'a short-term request never has it');
});

test('proof of insurance: missing (and a reason to deny) only where the property requires it', () => {
  const [lt] = rowsOf([longTerm('i4', { has_insurance: false })]);
  assert.deepEqual(missingDocs(lt, { requireRegistration: true }), []);
  assert.deepEqual(missingDocs(lt, { requireRegistration: true, requireInsurance: true }), ['insurance']);
  assert.equal(evidenceCards(lt, { requireInsurance: true }).find(c => c.which === 'insurance').present, false, 'shown as Not provided');
  assert.equal(initialDenyReason(lt, { requireInsurance: true }), 'document_missing');
  assert.equal(initialDenyReason(lt, {}), null);
  const [legacy] = rowsOf([longTerm('i5')]); // a backend without has_insurance
  assert.deepEqual(missingDocs(legacy, { requireInsurance: true }), ['insurance']);
});

test('proof of insurance: the address line falls back when the address or the unit is unknown', () => {
  assert.equal(insuranceAddressLine('2658 Doctor Carver Rd', '12B'), 'Should show 2658 Doctor Carver Rd, unit 12B');
  assert.equal(insuranceAddressLine('2658 Doctor Carver Rd', ''), 'Should show 2658 Doctor Carver Rd');
  assert.equal(insuranceAddressLine('', '12B'), 'Should show the address here, unit 12B');
  assert.equal(insuranceAddressLine(null, null), 'Should show the address here');
});

test('search finds a pass by the name on it, as typed, ignoring case and extra spaces', () => {
  const [long] = rowsOf([longTerm('n1', { plate_text: 'ABC1234', unit_number: '214', holder_name: 'Pat  Example' })]);
  for (const q of ['pat', 'EXAMPLE', 'pat example', ' Pat Example ']) assert.equal(matchesSearch(long, q), true, q);
  assert.equal(matchesSearch(long, 'zoe'), false);
  const [short] = rowsOf([], [shortTerm('n2', { visitor_name: 'Jordan Monroe' })]);
  assert.equal(matchesSearch(short, 'monroe'), true);
});

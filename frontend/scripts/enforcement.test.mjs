// Tests for frontend/src/lib/enforcement.js - the Enforcement tab's pure half (keyed boots, recorded as placements).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addressMapUrl, ago, canSeeEnforcement, dataUrlToBlob, deploymentLabel,
  isEnforcementAdmin, isLotLogicAgent, isOnCar, mapUrl, money,
} from '../src/lib/enforcement.js';

const NOW = new Date('2026-11-15T15:00:00Z').getTime();

test('canSeeEnforcement: exactly the two LotLogic emails, any case; never while viewing as a partner', () => {
  assert.equal(canSeeEnforcement({ email: 'gabriel@lotlogicparking.com' }), true);
  assert.equal(canSeeEnforcement({ email: 'Victor@LotLogicParking.com ' }), true);
  assert.equal(canSeeEnforcement({ email: 'victorsimmons2002@gmail.com', is_platform_admin: true }), false);
  assert.equal(canSeeEnforcement({ email: 'manager@property.com' }), false);
  assert.equal(canSeeEnforcement({ email: 'gabriel@lotlogicparking.com' }, { id: 'p1' }), false);
  assert.equal(canSeeEnforcement(null), false);
});

test('canSeeEnforcement: LotLogic agents too, signed in as themselves; no other company', () => {
  const agent = { _role: 'partner', email: 'dana@example.com', company_name: 'LotLogic', member_id: 'm1', member_role: 'driver' };
  assert.equal(isLotLogicAgent(agent), true);
  assert.equal(canSeeEnforcement(agent), true);
  assert.equal(canSeeEnforcement({ ...agent, member_role: 'dispatcher' }), true);
  assert.equal(isEnforcementAdmin(agent), false);
  // another tow company's team, and LotLogic's company login that names no person
  assert.equal(canSeeEnforcement({ ...agent, company_name: 'N Style Towing' }), false);
  assert.equal(canSeeEnforcement({ ...agent, member_id: null }), false);
  // before /auth/me has said which company it is
  assert.equal(canSeeEnforcement({ ...agent, company_name: undefined }), false);
  assert.equal(canSeeEnforcement(agent, { id: 'p1' }), false);
  // an admin's email on a partner session is not the admin
  assert.equal(isEnforcementAdmin({ _role: 'partner', email: 'gabriel@lotlogicparking.com' }), false);
  assert.equal(isEnforcementAdmin({ _role: 'owner', email: 'gabriel@lotlogicparking.com' }), true);
});

test('addressMapUrl and dataUrlToBlob', () => {
  assert.equal(addressMapUrl('4912 Daybreak Dr, Charlotte, NC'), 'https://www.google.com/maps/search/?api=1&query=4912%20Daybreak%20Dr%2C%20Charlotte%2C%20NC');
  assert.equal(addressMapUrl('  '), null);
  assert.equal(addressMapUrl(null), null);
  const b = dataUrlToBlob('data:image/png;base64,iVBORw==');
  assert.equal(b.type, 'image/png');
  assert.equal(b.size, 4);
});

test('ago: short relative times, "never" without one', () => {
  assert.equal(ago('2026-11-15T14:59:40Z', NOW), 'just now');
  assert.equal(ago('2026-11-15T14:56:00Z', NOW), '4 m ago');
  assert.equal(ago('2026-11-15T12:00:00Z', NOW), '3 h ago');
  assert.equal(ago('2026-11-11T13:00:00Z', NOW), '4 d ago');
  assert.equal(ago(null, NOW), 'never');
});

test('money, mapUrl, deploymentLabel, isOnCar', () => {
  assert.equal(money(27500), '$275');
  assert.equal(money(150), '$1.50');
  assert.equal(money(null), '—');
  assert.equal(mapUrl(35.37, -80.8), 'https://www.google.com/maps?q=35.37,-80.8');
  assert.equal(mapUrl(null, 1), null);
  assert.deepEqual(['active', 'release_authorized', 'unlocked', 'cancelled'].map(deploymentLabel),
    ['On the car', 'Released, take it off', 'Removed', 'Cancelled']);
  assert.equal(isOnCar({ status: 'active' }), true);
  assert.equal(isOnCar({ status: 'unlocked' }), false);
  assert.equal(isOnCar(null), false);
});

import { meters, paymentFlags, paymentsSummary, placeLine } from '../src/lib/enforcement.js';

const AT = { gps: { lat: 35.2831, lon: -80.8105, source: 'lock' }, geo: { at_property: true, property: 'Mayfield Memorial Apartments', distance_m: 85, nearest: 'Mayfield Memorial Apartments', nearest_m: 85 }, paid_amount_cents: 25000 };
const OFF = { gps: { lat: 35.37, lon: -80.80, source: 'lock' }, geo: { at_property: false, property: null, distance_m: null, nearest: 'Charlotte Travel Plaza', nearest_m: 8300 } };

test('meters and placeLine: at a property, off property, no GPS', () => {
  assert.deepEqual([85, 1234, 12345, null].map(meters), ['85 m', '1.2 km', '12 km', '']);
  assert.equal(placeLine(AT), 'Mayfield Memorial Apartments · 85 m from the address');
  assert.equal(placeLine(OFF), 'Not at a LotLogic property · nearest Charlotte Travel Plaza, 8.3 km');
  assert.equal(placeLine({ gps: null }), 'No GPS recorded');
});

test('paymentFlags: what needs a look on a payment', () => {
  assert.deepEqual(paymentFlags({ kind: 'boot', square: { fee_cents: 755, refunded_cents: 0 }, placement: AT }), []);
  assert.deepEqual(paymentFlags({ kind: 'boot', square: { fee_cents: null, refunded_cents: 0 }, placement: OFF }).map(f => f.key), ['off', 'nofee']);
  assert.deepEqual(paymentFlags({ kind: 'boot', square: null, placement: { gps: null }, not_in_square: true }).map(f => f.key), ['nosquare', 'nogps']);
  assert.deepEqual(paymentFlags({ kind: 'other', square: { fee_cents: 3, refunded_cents: 0 }, placement: null }).map(f => f.key), ['other']);
  // cash taken by an agent; and cash plus a card checkout that went through too
  const cash = { ...AT, release_reason: 'cash', cash_received_by: 'Sam Lee' };
  assert.deepEqual(paymentFlags({ kind: 'boot', square: null, cash: true, placement: cash }).map(f => f.label), ['Cash to Sam Lee']);
  assert.deepEqual(paymentFlags({ kind: 'boot', square: { status: 'COMPLETED', fee_cents: 755, refunded_cents: 0 }, placement: cash }).map(f => f.key), ['twice']);
  assert.equal(paymentFlags({ kind: 'boot', square: { status: 'COMPLETED', fee_cents: 755, refunded_cents: 0 }, placement: cash })[0].label, 'Paid in cash and by card: refund one');
});

test('paymentsSummary: boot payments only, Square numbers first', () => {
  const s = paymentsSummary([
    { kind: 'boot', square: { amount_cents: 25000, fee_cents: 755, refunded_cents: 0, net_cents: 24245 }, placement: AT },
    { kind: 'boot', square: { amount_cents: 25000, fee_cents: 755, refunded_cents: 25000, net_cents: -755 }, placement: OFF },
    { kind: 'boot', square: null, not_in_square: true, placement: { ...AT, square_fee_cents: 0 } },
    { kind: 'other', square: { amount_cents: 999, fee_cents: 30, net_cents: 969 }, placement: null },
  ]);
  assert.deepEqual(s, { count: 3, gross: 75000, fees: 1510, refunded: 25000, net: 48490, atProperty: 2, offProperty: 1, other: 1 });
});

test('paymentsSummary: a declined card is listed but not counted; a placement Square did not list nets its own numbers', () => {
  const s = paymentsSummary([
    { kind: 'boot', square: { status: 'FAILED', amount_cents: 25000, fee_cents: null, net_cents: 25000, refunded_cents: 0 }, placement: { geo: { at_property: true } } },
    { kind: 'boot', square: { status: 'COMPLETED', amount_cents: 25000, fee_cents: 755, net_cents: 24245, refunded_cents: 0 }, placement: { geo: { at_property: true } } },
    { kind: 'boot', square: null, not_in_square: true, placement: { paid_amount_cents: 25000, square_fee_cents: 700, refunded_amount_cents: 5000, geo: null } },
  ]);
  assert.equal(s.count, 2);
  assert.equal(s.gross, 50000);
  assert.equal(s.fees, 1455);
  assert.equal(s.refunded, 5000);
  assert.equal(s.net, 24245 + 19300);
  assert.equal(s.other, 0);
});

// ── Agents panel (lib/enforcement.js agent helpers) ──
import { agentBody, agentCoverage, agentRoleLabel, agentStatus } from '../src/lib/enforcement.js';

test('agentBody: a valid driver with a property becomes the agent-add body', () => {
  assert.deepEqual(
    agentBody({ name: ' Dana Reyes ', email: ' Dana@Example.com ', phone: '', role: 'driver', property_ids: ['p1', 'p1', ''] }),
    { body: { name: 'Dana Reyes', email: 'dana@example.com', phone: undefined, role: 'driver', property_ids: ['p1'] } },
  );
  assert.equal(agentBody({ name: 'Al', email: 'a@b.co', role: 'dispatcher', property_ids: [] }).body.role, 'dispatcher');
});

test('agentBody: what to fix, first problem first', () => {
  assert.equal(agentBody({}).error, "Enter the agent's name.");
  assert.equal(agentBody({ name: 'Al', email: 'nope', role: 'driver' }).error, 'Enter a valid email address.');
  assert.equal(agentBody({ name: 'Al', email: 'a@b.co', role: 'admin' }).error, 'Pick driver or dispatcher.');
  // No property is required: every agent boots at any property that isn't paused (owner, 2026-12-15).
  assert.deepEqual(agentBody({ name: 'Al', email: 'a@b.co', role: 'driver', property_ids: [] }).body.property_ids, []);
});

test('agentStatus and agentCoverage', () => {
  assert.equal(agentStatus({ has_password: false }).label, 'Invited · no password yet');
  assert.equal(agentStatus({ has_password: true, last_login_at: null }).label, 'Password set · never signed in');
  assert.equal(agentStatus({ has_password: true, last_login_at: '2026-11-15T12:00:00Z' }, NOW).label, 'Signed in 3 h ago');
  for (const a of [{ role: 'dispatcher', properties: [] }, { role: 'driver', properties: [{ name: 'A' }] }, { role: 'driver', properties: [] }]) {
    assert.equal(agentCoverage(a), 'Every property not paused');
  }
  assert.equal(agentRoleLabel('dispatcher'), 'Dispatcher');
});

// ── the Payments tab's three numbers ────────────────────────────
import { isNoMoney, moneySplit } from '../src/lib/enforcement.js';

test('moneySplit: completed card payments (any, less refunds), cash, and both; declines and $0 hidden', () => {
  const rows = [
    { kind: 'boot', square: { status: 'COMPLETED', amount_cents: 25000, refunded_cents: 0 } },
    { kind: 'other', square: { status: 'COMPLETED', amount_cents: 10000, refunded_cents: 2500 } }, // not tied to a boot: still card money
    { kind: 'other', square: { status: 'FAILED', amount_cents: 25000 } },
    { kind: 'other', square: { status: 'COMPLETED', amount_cents: 0 } },
    { kind: 'boot', cash: true, placement: { paid_amount_cents: 25000 } },
  ];
  assert.deepEqual(moneySplit(rows), { cardCents: 32500, cashCents: 25000, totalCents: 57500, card: 2, cash: 1, hidden: 2 });
  assert.deepEqual(moneySplit(null), { cardCents: 0, cashCents: 0, totalCents: 0, card: 0, cash: 0, hidden: 0 });
  assert.equal(isNoMoney(rows[2]), true);
  assert.equal(isNoMoney(rows[4]), false);
});

test('paymentFlags: a card reported at Boot off says so, and is not "not found in Square"', () => {
  const flags = paymentFlags({ kind: 'boot', square: null, cash: false, reported_card: true, not_in_square: false, placement: { gps: { lat: 1, lon: 1 }, geo: { at_property: true } } });
  assert.deepEqual(flags.map((f) => f.label), ['Card, reported by the agent']);
});

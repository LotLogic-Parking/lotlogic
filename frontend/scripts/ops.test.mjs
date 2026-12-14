// Tests for frontend/src/lib/ops.js - Admin › Today's pure half. The rules themselves are in admin-ops/ops.test.ts.
// Keyed boots are not registered: Today shows the boots on cars (open placements), nothing to assign.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as ops from '../src/lib/ops.js';
import { camerasSilentFirst, mapLayout, placementLine, STATUS_LABEL, tiles } from '../src/lib/ops.js';

const data = {
  properties: [
    { id: 'p1', name: 'Mayfield', working: true, lat: 35.30, lng: -80.80 },
    { id: 'p2', name: 'Trinity', working: false, lat: null, lng: null },
    { id: 'p3', name: 'No cams', working: null, lat: null, lng: null },
  ],
  cameras: [{ id: 'c1', name: 'Gate', silent: false }, { id: 'c2', name: 'Exit', silent: true }],
  placements: [
    { id: 'd1', plate_text: 'ABC123', boot_number: '7', property: 'Mayfield', status: 'active', applied_by: 'Sam', paid_at: null, dot: 'grey', position: { lat: 35.31, lon: -80.81 } },
    { id: 'd2', plate_text: 'RHT3307', boot_number: null, property: null, status: 'release_authorized', applied_by: null, paid_at: '2026-11-16T17:20:00Z', dot: 'red', position: null },
  ],
  officers: [
    { id: 'm1', name: 'Sam', partner_id: 'll', on_cars: 1 },
    { id: 'm2', name: 'Ana', partner_id: 'll', on_cars: 0 },
  ],
};

test('tiles: properties count only those with cameras; boots on cars and released ones to take off', () => {
  const t = Object.fromEntries(tiles(data).map(x => [x.key, x]));
  assert.equal(t.properties.value, '1 / 2');
  assert.equal(t.properties.tone, 'bad');
  assert.equal(t.cameras.value, '1 / 2');
  assert.equal(t.boots.label, 'Boots on cars');
  assert.equal(t.boots.value, '2');
  assert.equal(t.boots.sub, '1 released, to take off');
  assert.equal(t.boots.tone, 'neutral');
  assert.equal(t.agents.sub, '1 with boots on cars');
  assert.equal(tiles({}).find(x => x.key === 'cameras').tone, 'neutral');
});

test('placementLine: property, boot number, who placed it, paid', () => {
  assert.equal(placementLine(data.placements[0]), 'Mayfield · boot No. 7 · by Sam');
  assert.equal(placementLine(data.placements[1]), 'No property · paid');
  assert.equal(STATUS_LABEL.release_authorized, 'Released, take it off');
});

test('no boot registry: nothing to assign', () => {
  for (const gone of ['assignable', 'bootLine', 'WHERE_LABEL']) assert.equal(gone in ops, false, gone);
});

test('cameras: silent first', () => {
  assert.deepEqual(camerasSilentFirst(data.cameras).map(c => c.id), ['c2', 'c1']);
});

test('mapLayout: places what has coordinates inside the box and counts the rest', () => {
  const { points, missing } = mapLayout(data, 400, 240, 24);
  assert.equal(missing, 2);
  assert.deepEqual(points.map(p => p.id).sort(), ['d1', 'p1']);
  assert.equal(points.find(p => p.id === 'd1').dot, 'grey');
  for (const p of points) {
    assert.ok(p.x >= 24 && p.x <= 376, `x ${p.x}`);
    assert.ok(p.y >= 24 && p.y <= 216, `y ${p.y}`);
  }
  assert.deepEqual(mapLayout({ properties: [{ id: 'a' }] }), { points: [], missing: 1 });
});

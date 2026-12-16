import test from 'node:test';
import assert from 'node:assert/strict';
import {
  atProperty, centerOn, clampPan, clampZoom, dragPan, MAX_ZOOM, moveBody, passStale, stepZoom, STEPS, streamUrl, zoomLabel, zoomTransform,
} from '../src/lib/cameras.js';

test('a tap is one short step: pan is x (+ right), tilt is y (+ up)', () => {
  assert.deepEqual(moveBody('right'), { x: STEPS.small.speed, y: 0, ms: STEPS.small.ms });
  assert.deepEqual(moveBody('left', 'large'), { x: -STEPS.large.speed, y: 0, ms: STEPS.large.ms });
  assert.deepEqual(moveBody('up'), { x: 0, y: STEPS.small.speed, ms: STEPS.small.ms });
  assert.deepEqual(moveBody('down'), { x: 0, y: -STEPS.small.speed, ms: STEPS.small.ms });
  assert.deepEqual(moveBody('up', 'nonsense'), moveBody('up', 'small'));
  assert.throws(() => moveBody('sideways'));
});

test('steps stay short: the runner caps a move at 2 s, and 4G Stop lag adds to every step', () => {
  for (const s of Object.values(STEPS)) {
    assert.ok(s.ms <= 500 && s.speed <= 0.5);
  }
});

test('a pass is refreshed two minutes before it runs out', () => {
  const now = Date.UTC(2026, 11, 14, 22, 0, 0);
  assert.equal(passStale(null, now), true);
  assert.equal(passStale({ expires_at: new Date(now + 10 * 60_000).toISOString() }, now), false);
  assert.equal(passStale({ expires_at: new Date(now + 60_000).toISOString() }, now), true);
});

test('the stream URL carries the pass as ?t= (an <img> sends no headers)', () => {
  assert.equal(streamUrl({ url: 'https://r.example', token: 'a.b+c' }, '18ef3cd016f9'),
    'https://r.example/cam/18ef3cd016f9/stream?t=a.b%2Bc');
});

test('each restart of the stream gets its own address, so Safari reconnects', () => {
  const pass = { url: 'https://r.example', token: 't' };
  assert.notEqual(streamUrl(pass, 'c', 1), streamUrl(pass, 'c', 2));
  assert.equal(streamUrl(pass, 'c', 2), 'https://r.example/cam/c/stream?t=t&n=2');
});

test('a property shows only its own cameras, in the order they came', () => {
  const cams = [
    { id: '1', property_id: 'p3720', name: 'Main' },
    { id: '2', property_id: 'p3720', name: 'Dumpster' },
    { id: '3', property_id: 'p5015', name: 'Main' },
    { id: '4', property_id: null, name: 'Unassigned' },
  ];
  assert.deepEqual(atProperty(cams, 'p3720').map(c => c.id), ['1', '2']);
  assert.deepEqual(atProperty(cams, 'p5015').map(c => c.id), ['3']);
  assert.deepEqual(atProperty(cams, 'other'), []);
  assert.deepEqual(atProperty(cams, null), []);
  assert.deepEqual(atProperty(null, 'p3720'), []);
});

test('zoom is 1x to 4x, in stops', () => {
  assert.equal(clampZoom(0.5), 1);
  assert.equal(clampZoom(9), MAX_ZOOM);
  assert.equal(clampZoom(NaN), 1);
  assert.equal(stepZoom(1, 1), 1.5);
  assert.equal(stepZoom(1.5, 1), 2);
  assert.equal(stepZoom(4, 1), 4);
  assert.equal(stepZoom(2, -1), 1.5);
  assert.equal(stepZoom(1, -1), 1);
  // After a pinch to 2.4x the buttons go to the next stop either way.
  assert.equal(stepZoom(2.4, 1), 3);
  assert.equal(stepZoom(2.4, -1), 2);
});

test('panning never shows past the edge of the picture', () => {
  assert.deepEqual(clampPan({ x: 0.3, y: -0.3 }, 1), { x: 0, y: 0 });
  // At 2x a quarter of the picture can go off each side.
  assert.deepEqual(clampPan({ x: 0.9, y: -0.9 }, 2), { x: 0.25, y: -0.25 });
  assert.deepEqual(clampPan({ x: 0.1, y: 0.2 }, 2), { x: 0.1, y: 0.2 });
  assert.deepEqual(clampPan(null, 2), { x: 0, y: 0 });
  // Zooming back out pulls the picture back into place.
  assert.deepEqual(clampPan({ x: 0.25, y: 0.25 }, 1.5), { x: 1 / 6, y: 1 / 6 });
});

test('a drag moves the picture with the finger, less the more it is zoomed', () => {
  // 100 px right on a 400 px wide picture at 2x: an eighth of the picture.
  assert.deepEqual(dragPan({ x: 0, y: 0 }, 100, 0, 400, 225, 2), { x: 0.125, y: 0 });
  assert.deepEqual(dragPan({ x: 0.2, y: 0 }, 400, 0, 400, 225, 2), { x: 0.25, y: 0 });
  assert.deepEqual(dragPan({ x: 0, y: 0 }, 100, 100, 400, 225, 1), { x: 0, y: 0 });
});

test('the transform and the label', () => {
  assert.equal(zoomTransform(1, { x: 0.2, y: 0 }), 'none');
  assert.equal(zoomTransform(2, { x: 0.25, y: -0.1 }), 'scale(2) translate(25%, -10%)');
  assert.equal(zoomTransform(2, { x: 0.9, y: 0 }), 'scale(2) translate(25%, 0%)');
  assert.equal(zoomLabel(1), '1×');
  assert.equal(zoomLabel(1.5), '1.5×');
  assert.equal(zoomLabel(2.37), '2.4×');
});

test('a double tap centres the spot that was tapped, as far as the edges allow', () => {
  assert.deepEqual(centerOn(0.1, -0.2, 2), { x: -0.1, y: 0.2 });
  assert.deepEqual(centerOn(0.5, 0.5, 2), { x: -0.25, y: -0.25 });
  assert.deepEqual(centerOn(0.3, 0.3, 1), { x: 0, y: 0 });
});

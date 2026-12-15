import test from 'node:test';
import assert from 'node:assert/strict';
import { atProperty, moveBody, passStale, STEPS, streamUrl } from '../src/lib/cameras.js';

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

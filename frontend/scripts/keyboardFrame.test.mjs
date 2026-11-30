// Tests for frontend/src/lib/keyboardFrame.js — where a sheet sits while the
// phone keyboard is open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keyboardFrame, revealDelta } from '../src/lib/keyboardFrame.js';

test('no keyboard (visual viewport = layout viewport): no override', () => {
  assert.equal(keyboardFrame({ height: 844, offsetTop: 0, scale: 1 }, 844), null);
  assert.equal(keyboardFrame({ height: 843.4, offsetTop: 0 }, 844), null, 'sub-pixel rounding is not a keyboard');
});

test('keyboard open: the visible box, rounded', () => {
  assert.deepEqual(keyboardFrame({ height: 508.6, offsetTop: 0, scale: 1 }, 844), { top: 0, height: 509 });
  assert.deepEqual(keyboardFrame({ height: 508, offsetTop: 120.2, scale: 1 }, 844), { top: 120, height: 508 });
});

test('pinch-zoomed or missing data: no override', () => {
  assert.equal(keyboardFrame({ height: 400, offsetTop: 30, scale: 2 }, 844), null);
  assert.equal(keyboardFrame(null, 844), null);
  assert.equal(keyboardFrame({ height: 0 }, 844), null);
  assert.equal(keyboardFrame({ height: 500 }, 0), null);
});

test('revealDelta: how far to scroll a box so the field is inside it', () => {
  const box = { top: 100, bottom: 500 };
  assert.equal(revealDelta(box, { top: 200, bottom: 260 }), 0, 'already visible');
  assert.equal(revealDelta(box, { top: 470, bottom: 534 }), 46, 'below: scroll down to its bottom + 12');
  assert.equal(revealDelta(box, { top: 90, bottom: 150 }), -22, 'above: scroll up to its top - 12');
  assert.equal(revealDelta(box, { top: 300, bottom: 900 }), 188, 'taller than the box: its top, not its bottom');
});

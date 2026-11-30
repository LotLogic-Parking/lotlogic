// Tests for frontend/src/lib/plateEntry.js — the plate box's pure half.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PLATE_HINT, plateDescribedBy, plateDisplay, plateSaved } from '../src/lib/plateEntry.js';

test('the box shows what was typed, in capitals', () => {
  assert.equal(plateDisplay('abc 12-3'), 'ABC 12-3');
  assert.equal(plateDisplay(null), '');
  assert.equal(plateDisplay('abc').length, 3, 'same length, so the caret can stay put');
});

test('the saved value: spaces, dashes and dots out, via the shared normalizer', () => {
  assert.equal(plateSaved('abc 1234'), 'ABC1234');
  assert.equal(plateSaved('ABC-1234'), 'ABC1234');
  assert.equal(plateSaved('a.b.c 12'), 'ABC12');
  assert.equal(plateSaved('ABC 1234 NC'), 'ABC1234', 'a trailing state is dropped, as on the QR pages');
  assert.equal(plateSaved('  '), '');
});

test('the hint says the spaces and dashes come out', () => {
  assert.equal(PLATE_HINT, 'Spaces and dashes are fine, we take them out.');
});

test('aria-describedby: the error (or else the note), then the hint', () => {
  assert.equal(plateDescribedBy('p', { hint: 'h' }), 'p-hint');
  assert.equal(plateDescribedBy('p', { error: 'e', note: 'n', hint: 'h' }), 'p-error p-hint');
  assert.equal(plateDescribedBy('p', { note: 'n' }), 'p-note');
  assert.equal(plateDescribedBy('p', {}), undefined);
});

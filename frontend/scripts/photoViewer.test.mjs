// Tests for frontend/src/lib/photoViewer.js - the full-screen photo viewer, pure half.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SWIPE_MIN_PX, captionLine, cleanPhotos, counterText, downloadName, keyAction, nextZoom, swipeStep, wrapIndex,
} from '../src/lib/photoViewer.js';

test('wrapIndex: the arrows go round', () => {
  assert.equal(wrapIndex(3, 3), 0);
  assert.equal(wrapIndex(-1, 3), 2);
  assert.equal(wrapIndex(1, 3), 1);
  assert.equal(wrapIndex(5, 0), 0);
  assert.equal(wrapIndex(undefined, 4), 0);
});

test('swipeStep: left is next, right is previous, short or vertical moves are nothing', () => {
  assert.equal(swipeStep(300, 100, 300 - SWIPE_MIN_PX - 1, 110), 1);
  assert.equal(swipeStep(100, 100, 220, 90), -1);
  assert.equal(swipeStep(100, 100, 130, 100), 0);
  assert.equal(swipeStep(100, 100, 40, 200), 0);  // mostly a scroll
  assert.equal(swipeStep(NaN, 0, 0, 0), 0);
});

test('keyAction: Left, Right and Esc', () => {
  assert.equal(keyAction('ArrowRight'), 'next');
  assert.equal(keyAction('ArrowLeft'), 'prev');
  assert.equal(keyAction('Escape'), 'close');
  assert.equal(keyAction('Enter'), null);
});

test('captionLine and counterText', () => {
  // When the car was seen, never which camera (decision 2026-11-30).
  assert.equal(captionLine({ camera: 'Entrance camera', at: '2026-11-29T19:58:00Z' }), 'Seen Sun Nov 29, 2:58 PM');
  assert.equal(captionLine({ label: 'Photo from our boot team', at: '2026-11-29T19:58:00Z' }), 'Photo from our boot team · Sun Nov 29, 2:58 PM');
  assert.equal(captionLine({ at: null }), '');
  assert.equal(counterText(0, 4), 'Photo 1 of 4');
  assert.equal(counterText(5, 4), 'Photo 2 of 4');
  assert.equal(counterText(0, 1), '');
});

test('cleanPhotos: drops photos with no URL and repeats of one URL', () => {
  const out = cleanPhotos([{ url: 'a', key: 'k1' }, { url: '' }, null, { url: 'a', key: 'k2' }, { url: ' b ' }]);
  assert.deepEqual(out.map(p => [p.key, p.url]), [['k1', 'a'], ['b', 'b']]);
  assert.deepEqual(cleanPhotos(undefined), []);
});

test('downloadName and zoom steps', () => {
  assert.equal(downloadName({ plate: 'pnx-4821' }, 1), 'PNX4821-2.jpg');
  assert.equal(downloadName({}, 0), 'photo-1.jpg');
  assert.equal(nextZoom(1, 1), 1.5);
  assert.equal(nextZoom(3, 1), 3);
  assert.equal(nextZoom(1, -1), 1);
  assert.equal(nextZoom(2, -1), 1.5);
});

// Tests for frontend/src/lib/plateScan.js - the live plate scanner's rules (Check a plate).
import test from 'node:test';
import assert from 'node:assert/strict';
import { boxStyle, cameraErrorText, canScanLive, FRAME_BUDGET, frameSize, newScan, scanStatus, scanStep } from '../src/lib/plateScan.js';

const ans = (plate, score, box = null) => ({ read: { plate, score, state: 'NC', make: null, model: null, color: null }, box });

test('a sure read locks at once, normalized, with its box', () => {
  const s = scanStep(newScan(), ans('kmd-4821', 0.91, { xmin: 1, ymin: 2, xmax: 3, ymax: 4 }));
  assert.equal(s.locked.read.plate, 'KMD4821');
  assert.deepEqual(s.locked.box, { xmin: 1, ymin: 2, xmax: 3, ymax: 4 });
  assert.equal(s.frames, 1);
});

test('a weak read locks only when the next frame reads the same plate', () => {
  let s = scanStep(newScan(), ans('KMD4821', 0.6));
  assert.equal(s.locked, null);
  assert.equal(s.weak, 'KMD4821');
  assert.equal(scanStep(s, ans('KMD4B21', 0.6)).locked, null);       // a different weak read starts over
  assert.equal(scanStep(s, null).weak, '');                          // a dropped frame too
  s = scanStep(s, ans('KMD4821', 0.55));
  assert.equal(s.locked.read.plate, 'KMD4821');
});

test('no plate, a one-character read and a very unsure read never lock', () => {
  for (const a of [null, {}, ans(null, 0), ans('K', 0.99), ans('KMD4821', 0.3)]) {
    const s = scanStep(newScan(), a);
    assert.equal(s.locked, null);
    assert.equal(s.weak, '');
  }
});

test('the scanner pauses when its frame budget is spent, and not before', () => {
  let s = newScan();
  for (let i = 1; i < FRAME_BUDGET; i++) { s = scanStep(s, null); assert.equal(s.paused, false, `frame ${i}`); }
  s = scanStep(s, null);
  assert.equal(s.paused, true);
  assert.equal(scanStep({ ...newScan(), frames: FRAME_BUDGET - 1 }, ans('KMD4821', 0.9)).paused, false); // a lock is not a pause
});

test('frames are sent small, never enlarged', () => {
  assert.deepEqual(frameSize(1920, 1080), { width: 1024, height: 576 });
  assert.deepEqual(frameSize(720, 1280), { width: 576, height: 1024 });
  assert.deepEqual(frameSize(640, 480), { width: 640, height: 480 });
  assert.equal(frameSize(0, 0), null);
});

test('the plate box is drawn in percentages of the frame, inside it', () => {
  assert.deepEqual(boxStyle({ xmin: 256, ymin: 144, xmax: 512, ymax: 288 }, { width: 1024, height: 576 }, 0),
    { left: '25.00%', top: '25.00%', width: '25.00%', height: '25.00%' });
  const edge = boxStyle({ xmin: 0, ymin: 0, xmax: 1024, ymax: 576 }, { width: 1024, height: 576 });
  assert.deepEqual(edge, { left: '0.00%', top: '0.00%', width: '100.00%', height: '100.00%' });
  assert.equal(boxStyle(null, { width: 10, height: 10 }), null);
  assert.equal(boxStyle({ xmin: 1, ymin: 1, xmax: 2, ymax: 2 }, null), null);
});

test('a camera that will not start says why and offers the photo', () => {
  assert.match(cameraErrorText({ name: 'NotAllowedError' }), /blocked.*scan with a photo/);
  assert.match(cameraErrorText({ name: 'NotFoundError' }), /No camera/);
  assert.match(cameraErrorText({ name: 'NotReadableError' }), /Another app/);
  assert.match(cameraErrorText(null), /isn't available here/);
  assert.equal(canScanLive({}), false);
  assert.equal(canScanLive({ mediaDevices: { getUserMedia() {} } }), true);
});

test('the status line', () => {
  assert.equal(scanStatus({ state: 'starting' }), 'Starting the camera…');
  assert.equal(scanStatus({ state: 'scanning', weak: '' }), 'Point the camera at the plate');
  assert.equal(scanStatus({ state: 'scanning', weak: 'KMD4821' }), 'Reading KMD4821… hold steady');
  assert.match(scanStatus({ state: 'paused' }), /Keep scanning/);
});

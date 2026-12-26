// Tests for frontend/src/lib/bootRequests.js - boot requests on the office's Today screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOT_REASONS, bootPhotoPath, bootPhotos, decisionCopy, decisionError, decisionOutcome, enforcementStatus, expiryLine,
  isPastDeadline, pendingBootRequests, reasonLabel, sentLine,
} from '../src/lib/bootRequests.js';

const NOW = Date.parse('2026-11-29T20:45:00Z'); // Sun 3:45 PM in Charlotte
const at = (min) => new Date(NOW + min * 60000).toISOString();
const req = (over = {}) => ({
  id: 'r1', property_id: 'p1', plate: 'PNX4821', reason: 'no_pass', reason_label: 'No parking pass', notes: 'Gray sedan by the bin',
  status: 'pending', requested_at: at(-47), expires_at: at(147), requested_by_name: 'Victor', photo_count: 2,
  has_camera_photo: true, last_seen_at: at(-4), can_decide: true, ...over,
});

test('reasons: the backend list, and the label the server sends wins', () => {
  assert.equal(Object.keys(BOOT_REASONS).length, 9);
  assert.equal(reasonLabel(req()), 'No parking pass');
  assert.equal(reasonLabel({ reason: 'fire_lane' }), 'Fire lane');
  assert.equal(reasonLabel({ reason: 'nonsense' }), 'Other');
  for (const label of Object.values(BOOT_REASONS)) assert.doesNotMatch(label, /resident|visitor|guest|temporary|permanent|driver/i);
});

test('pendingBootRequests: pending only, soonest deadline first, junk dropped', () => {
  const list = pendingBootRequests([
    req({ id: 'a', expires_at: at(120) }), req({ id: 'b', status: 'approved' }), null, { status: 'pending' },
    req({ id: 'c', expires_at: at(10) }), req({ id: 'd', status: 'expired' }),
  ]);
  assert.deepEqual(list.map(r => r.id), ['c', 'a']);
  assert.deepEqual(pendingBootRequests(undefined), []);
});

test('the deadline: "Expires … if you do nothing", and past it nothing is booted', () => {
  assert.equal(expiryLine(req(), NOW), 'Expires 6:12 PM if you do nothing · the car will not be booted');
  assert.equal(isPastDeadline(req(), NOW), false);
  const past = req({ expires_at: at(-1) });
  assert.equal(isPastDeadline(past, NOW), true);
  assert.equal(expiryLine(past, NOW), 'Expired · the car will not be booted');
  assert.match(expiryLine(req({ expires_at: at(60 * 30) }), NOW), /^Expires Mon Nov 30, 9:45 PM if you do nothing/);
});

test('sentLine: who sent it and when, and when the camera last saw the car', () => {
  assert.equal(sentLine(req()), 'Sent 2:58 PM by Victor · last seen 3:41 PM');
  assert.equal(sentLine(req({ requested_at: null, last_seen_at: null })), 'Sent by Victor');
  assert.equal(sentLine({}), '');
});

test('photos: ours first, then the camera\'s, all through the backend route', () => {
  const photos = bootPhotos(req());
  assert.deepEqual(photos.map(p => p.url), ['/boot-approvals/r1/photos/0', '/boot-approvals/r1/photos/1', '/boot-approvals/r1/photos/camera']);
  assert.deepEqual(photos.map(p => p.label), ['Photo from our boot team', 'Photo from our boot team', undefined]);
  assert.equal(photos[0].plate, 'PNX4821');
  assert.deepEqual(bootPhotos(req({ photo_count: 0, has_camera_photo: false })), []);
  assert.equal(bootPhotos(req({ photo_count: 50, has_camera_photo: false })).length, 8);
  assert.equal(bootPhotoPath('a b', 0), '/boot-approvals/a%20b/photos/0');
  assert.deepEqual(bootPhotos(null), []);
});

test('decisionCopy: one question each way, no fee, final', () => {
  const a = decisionCopy('approve', req(), 'Norman Lofts');
  assert.equal(a.title, 'Approve the boot for PNX4821?');
  assert.match(a.body, /^Our boot team may boot PNX4821 at Norman Lofts\./);
  assert.equal(a.confirm, 'Approve boot');
  const d = decisionCopy('deny', req(), 'Norman Lofts');
  assert.equal(d.confirm, 'Deny');
  assert.match(d.done, /will not be booted/);
  for (const c of [a, d]) assert.doesNotMatch(Object.values(c).join(' '), /\$|\bfee\b|driver/i);
});

test('decisionError: answered elsewhere or expired closes; anything else stays to retry', () => {
  for (const err of [{ status: 409 }, { status: 404 }, { status: 410 }, { status: 400, code: 'already_decided' }]) {
    assert.equal(decisionError(err).gone, true);
  }
  assert.deepEqual(decisionError({ status: 403 }).gone, false);
  assert.equal(decisionError({ status: 500 }).text, "Couldn't send your answer. Try again.");
  assert.equal(decisionError(new Error('network')).gone, false);
});

test('enforcementStatus: starts before go-live, paused when a pause runs, on otherwise, unknown until read', () => {
  assert.deepEqual(enforcementStatus({ banners: [], beforeGoLive: false }), { key: 'on', text: 'Enforcement on' });
  assert.deepEqual(enforcementStatus({ banners: [{ kind: 'active', title: 'Enforcement paused until Wed 6:00 PM' }] }),
    { key: 'paused', text: 'Enforcement paused until Wed 6:00 PM' });
  // A scheduled pause does not stop enforcement yet.
  assert.equal(enforcementStatus({ banners: [{ kind: 'scheduled', title: 'x' }] }).key, 'on');
  assert.equal(enforcementStatus({ banners: null }), null);
  assert.deepEqual(enforcementStatus({ banners: null, beforeGoLive: true, goLiveLabel: 'Jan 1, 2027' }), { key: 'starts', text: 'Enforcement starts Jan 1, 2027' });
});

test('decisionOutcome: the request as the server now has it decides the words', () => {
  assert.equal(decisionOutcome('approve', { plate: 'PNX4821', status: 'approved' }), 'Approved. Our boot team may boot PNX4821.');
  assert.equal(decisionOutcome('deny', { plate: 'PNX4821', status: 'denied' }), 'Denied. PNX4821 will not be booted.');
  // Answered first by email the other way: never flips, says so.
  assert.equal(decisionOutcome('approve', { plate: 'PNX4821', status: 'denied', decided_via: 'email' }), 'Already denied by email. PNX4821 will not be booted.');
  assert.equal(decisionOutcome('deny', { plate: 'PNX4821', status: 'approved', decided_via: 'dashboard' }), 'Already approved. Our boot team may boot PNX4821.');
  assert.match(decisionOutcome('approve', { plate: 'PNX4821', status: 'cancelled' }), /^Not booted: PNX4821 has a parking pass now or has left/);
  assert.equal(decisionOutcome('approve', { plate: 'PNX4821', status: 'expired' }), 'This request had already expired. PNX4821 will not be booted.');
  assert.equal(decisionOutcome('approve', null, { plate: 'ABC1' }), 'Approved. Our boot team may boot ABC1.');
});

test('expiryLine for LotLogic: the office answers, not "you"', () => {
  const L = { audience: 'lotlogic' };
  assert.equal(expiryLine(req(), NOW, L), 'Expires 6:12 PM if the office does not answer · the car will not be booted');
  assert.equal(expiryLine(req({ expires_at: null }), NOW, L), 'The car will not be booted unless the office approves');
  assert.equal(expiryLine(req({ expires_at: at(-1) }), NOW, L), 'Expired · the car will not be booted');
  // The office's words are unchanged.
  assert.equal(expiryLine(req(), NOW), 'Expires 6:12 PM if you do nothing · the car will not be booted');
  assert.equal(expiryLine(req(), NOW, { audience: 'office' }), expiryLine(req(), NOW));
  assert.equal(expiryLine(req({ expires_at: null }), NOW), 'The car will not be booted unless you approve');
});

// Tests for frontend/src/lib/bootSender.js - boot requests, the sending side (Enforcement tab).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addPhotos, addPhotosNote, candidatePhoto, candidatePhotoLabel, candidatePhotos, candidateStatus, cleanCandidates, cleanSent, decidedLine,
  defaultPropertyId, filterCandidates, isPhotoFile, loadErrorText, MAX_PHOTOS, NOTES_MAX, openRequestChip, patchPhoto,
  photoKeys, photoPercent, photosCountLine, reasonOptions, removePhoto, requestStatus, seenLine, sendBody, sendError,
  sendState, sentFlash, suggestedReason, upsertSent, uploadErrorText, whenLabel,
} from '../src/lib/bootSender.js';
import { errorFromResponse } from '../src/lib/api.js';

const NOW = Date.parse('2026-11-29T20:45:00Z'); // Sun 3:45 PM in Charlotte
const at = (min) => new Date(NOW + min * 60000).toISOString();
const BANNED = /\b(resident|visitor|guest|temporary|permanent|driver)s?\b/i;
const MONEY = /\$|\bfee\b|\bfine\b/i;

const cand = (over = {}) => ({
  plate: 'PNX-4821', normalized_plate: 'PNX4821', session_id: 's1', first_seen_at: at(-120), last_seen_at: at(-4),
  camera_photo_url: 'https://pub.r2.dev/snap/1.jpg', status: 'no_pass', pass_valid_until: null, open_request: null, ...over,
});
const req = (over = {}) => ({
  id: 'r1', property_id: 'p1', plate: 'PNX4821', reason: 'no_pass', reason_label: 'No parking pass', notes: null,
  status: 'pending', requested_at: at(-30), expires_at: at(150), decided_at: null, decided_via: null, decided_by: null,
  decision_note: null, requested_by_name: 'Victor', photo_count: 2, has_camera_photo: true, last_seen_at: at(-4), ...over,
});
const photo = (over = {}) => ({ id: 'a', file: { name: 'a.jpg', type: 'image/jpeg', size: 1000 }, status: 'done', loaded: 1000, total: 1000, key: 'k-a', error: '', ...over });

test('reasons: the contract list, in order, Other last', () => {
  const opts = reasonOptions();
  assert.deepEqual(opts.map(o => o.key), ['no_pass', 'expired_pass', 'assigned_space', 'fire_lane', 'accessible_space', 'blocking', 'dumping', 'abandoned', 'other']);
  assert.equal(opts[2].label, 'Parked in an assigned or reserved space');
  assert.equal(opts.at(-1).label, 'Other');
});

test('whenLabel: the clock today in Charlotte, a date otherwise', () => {
  assert.equal(whenLabel(at(-4), NOW), '3:41 PM');
  assert.equal(whenLabel(at(-24 * 60), NOW), 'Sat Nov 28, 3:45 PM');
  assert.equal(whenLabel(null, NOW), '');
  assert.equal(whenLabel('nonsense', NOW), '');
});

test('candidate status chips: the four statuses, in parking-pass words only', () => {
  assert.deepEqual(candidateStatus(cand(), NOW), { key: 'none', text: 'No parking pass' });
  assert.deepEqual(candidateStatus(cand({ status: 'visitor_pass', pass_valid_until: at(60) }), NOW), { key: 'pass', text: 'Parking pass until 4:45 PM' });
  assert.deepEqual(candidateStatus(cand({ status: 'pass_expired', pass_valid_until: at(-90) }), NOW), { key: 'soon', text: 'Parking pass expired 2:15 PM' });
  assert.deepEqual(candidateStatus(cand({ status: 'pass_expired' }), NOW), { key: 'soon', text: 'Parking pass expired' });
  assert.deepEqual(candidateStatus(cand({ status: 'awaiting_office' }), NOW), { key: 'wait', text: 'Waiting for office approval' });
  assert.deepEqual(candidateStatus(cand({ status: 'something_new' }), NOW), { key: 'none', text: 'No parking pass' });
  for (const s of ['visitor_pass', 'pass_expired', 'no_pass', 'awaiting_office']) {
    assert.doesNotMatch(candidateStatus(cand({ status: s, pass_valid_until: at(5) }), NOW).text, BANNED);
  }
});

test('the open-request chip: waiting or approved; none when expired, closed or absent', () => {
  assert.equal(openRequestChip(cand(), NOW), null);
  assert.deepEqual(openRequestChip(cand({ open_request: { id: 'r1', status: 'pending', expires_at: at(30) } }), NOW), { key: 'boot', text: 'Request waiting for the office' });
  assert.equal(openRequestChip(cand({ open_request: { id: 'r1', status: 'pending', expires_at: at(-1) } }), NOW), null);
  assert.deepEqual(openRequestChip(cand({ open_request: { id: 'r1', status: 'approved', expires_at: at(30) } }), NOW), { key: 'pass', text: 'Approved: go ahead' });
  assert.equal(openRequestChip(cand({ open_request: { id: 'r1', status: 'denied' } }), NOW), null);
});

test('seen line, suggested reason, plate search', () => {
  assert.equal(seenLine(cand(), NOW), 'First seen 1:45 PM · last seen 3:41 PM');
  assert.equal(seenLine(cand({ first_seen_at: at(-4) }), NOW), 'Seen 3:41 PM');
  assert.equal(seenLine(cand({ first_seen_at: null, last_seen_at: null }), NOW), '');
  assert.equal(suggestedReason(cand()), 'no_pass');
  assert.equal(suggestedReason(cand({ status: 'pass_expired' })), 'expired_pass');
  assert.equal(suggestedReason(cand({ status: 'visitor_pass' })), '');
  const list = [cand(), cand({ plate: 'KMD 4821', normalized_plate: 'KMD4821' }), cand({ plate: 'ZZZ111', normalized_plate: 'ZZZ111' })];
  assert.equal(filterCandidates(list, '').length, 3);
  assert.deepEqual(filterCandidates(list, '4821').map(c => c.normalized_plate), ['PNX4821', 'KMD4821']);
  assert.deepEqual(filterCandidates(list, 'pnx-48').map(c => c.normalized_plate), ['PNX4821']);
  assert.deepEqual(filterCandidates(list, 'nope'), []);
});

test('cleanCandidates keeps rows with a plate; photos for the viewer', () => {
  assert.equal(cleanCandidates({ candidates: [cand(), null, { plate: '' }, 'x', { normalized_plate: 'A' }] }).length, 1);
  assert.deepEqual(cleanCandidates({}), []);
  assert.deepEqual(cleanCandidates(undefined), []);
  const p = candidatePhoto(cand(), NOW);
  assert.equal(p.url, 'https://pub.r2.dev/snap/1.jpg');
  assert.equal(p.plate, 'PNX-4821');
  assert.equal(p.key, 'cand:PNX4821');
  assert.deepEqual(p.status, { key: 'none', text: 'No parking pass' });
  assert.equal(candidatePhoto(cand({ camera_photo_url: null }), NOW), null);
  assert.equal(candidatePhotos([cand(), cand({ camera_photo_url: '' })], NOW).length, 1);
});

test('adding photos: up to 8, non-photos left out, each starts uploading', () => {
  let n = 0;
  const id = () => `p${++n}`;
  const f = (name, type = 'image/jpeg') => ({ name, type, size: 10 });
  const one = addPhotos([], [f('a.jpg'), f('notes.pdf', 'application/pdf'), f('b.heic', '')], id);
  assert.equal(one.items.length, 2);
  assert.equal(one.notPhotos, 1);
  assert.equal(one.dropped, 0);
  assert.deepEqual(one.items.map(p => [p.id, p.status, p.key]), [['p1', 'uploading', null], ['p2', 'uploading', null]]);
  const seven = Array.from({ length: 7 }, (_, i) => f(`${i}.jpg`));
  const two = addPhotos(one.items, seven, id);
  assert.equal(two.items.length, MAX_PHOTOS);
  assert.equal(two.dropped, 1);
  assert.equal(addPhotosNote(two), 'Only 8 photos fit, so 1 was left out.');
  assert.equal(addPhotosNote(one), '1 file was not a photo and was left out.');
  assert.equal(addPhotosNote({ dropped: 3, notPhotos: 2 }), 'Only 8 photos fit, so 3 were left out. 2 files were not a photo and were left out.');
  assert.equal(addPhotosNote({}), '');
  assert.equal(isPhotoFile({ type: 'image/png' }), true);
  assert.equal(isPhotoFile({ type: '', name: 'IMG_0001.HEIC' }), true);
  assert.equal(isPhotoFile({ type: 'video/mp4', name: 'a.mp4' }), false);
});

test('photo list helpers: patch, remove, keys in order, percent, count line', () => {
  const list = [photo({ id: 'a', key: 'k-a' }), photo({ id: 'b', status: 'uploading', key: null, loaded: 250, total: 1000 }), photo({ id: 'c', key: 'k-c' })];
  assert.deepEqual(photoKeys(list), ['k-a', 'k-c']);
  assert.deepEqual(photoKeys(patchPhoto(list, 'b', { status: 'done', key: 'k-b' })), ['k-a', 'k-b', 'k-c']);
  assert.deepEqual(removePhoto(list, 'a').map(p => p.id), ['b', 'c']);
  assert.equal(photoPercent(list[1]), 25);
  assert.equal(photoPercent(list[0]), 100);
  assert.equal(photoPercent(photo({ status: 'uploading', loaded: 1000, total: 1000 })), 99); // 100 only once the key is back
  assert.equal(photoPercent(photo({ status: 'uploading', total: 0 })), 0);
  assert.equal(photosCountLine(list), '3 of 8 photos');
});

test('upload errors: too big, not a photo, no connection, scope, anything else', () => {
  assert.match(uploadErrorText(errorFromResponse(413, { detail: 'too_large' })), /too big \(10 MB at most\)/);
  assert.match(uploadErrorText(errorFromResponse(400, { detail: 'unsupported_type' })), /can't be read as a photo/);
  assert.match(uploadErrorText(Object.assign(new Error('network error'), { network: true })), /no connection/);
  assert.match(uploadErrorText(errorFromResponse(404, { detail: 'not_found' })), /can't send boot requests at this property/);
  assert.equal(uploadErrorText(errorFromResponse(500, null)), "Didn't upload. Tap Retry.");
});

test('sendState: what is still needed, then the photos, then ready', () => {
  const ok = { plate: 'PNX4821', reason: 'no_pass', notes: '', photos: [photo()] };
  assert.deepEqual(sendState(ok), { ready: true, line: '' });
  assert.equal(sendState({}).line, 'Still needed: the plate, a photo, a reason.');
  assert.equal(sendState({ ...ok, plate: ' - ' }).line, 'Still needed: the plate.');
  assert.equal(sendState({ ...ok, photos: [] }).line, 'Still needed: a photo.');
  assert.equal(sendState({ ...ok, reason: 'made_up' }).line, 'Still needed: a reason.');
  assert.equal(sendState({ ...ok, reason: 'other', notes: '   ' }).line, 'Still needed: a note saying what is wrong.');
  assert.equal(sendState({ ...ok, reason: 'other', notes: 'Parked across two spaces' }).ready, true);
  assert.equal(sendState({ ...ok, notes: 'x'.repeat(NOTES_MAX + 1) }).line, 'Notes are too long (1,000 characters at most).');
  assert.deepEqual(sendState({ ...ok, photos: [photo(), photo({ id: 'b', status: 'uploading', key: null })] }), { ready: false, line: 'Photos are still uploading…' });
  assert.deepEqual(sendState({ ...ok, photos: [photo({ status: 'error', key: null })] }), { ready: false, line: "Retry or remove the photos that didn't upload." });
});

test('sendBody: the contract body; notes and session only when there', () => {
  const photos = [photo({ key: 'k1' }), photo({ id: 'b', status: 'error', key: null }), photo({ id: 'c', key: 'k3' })];
  assert.deepEqual(sendBody({ propertyId: 'p1', plate: ' pnx 4821 ', sessionId: 's1', reason: 'fire_lane', notes: '  Blocking the hydrant ', photos }), {
    property_id: 'p1', plate: 'PNX 4821', reason: 'fire_lane', photo_keys: ['k1', 'k3'], session_id: 's1', notes: 'Blocking the hydrant',
  });
  assert.deepEqual(sendBody({ propertyId: 'p1', plate: 'ABC1234', reason: 'no_pass', notes: '', photos }), {
    property_id: 'p1', plate: 'ABC1234', reason: 'no_pass', photo_keys: ['k1', 'k3'],
  });
});

test('sendError: open request, no approver, network, 422 codes, scope, the rest', () => {
  assert.deepEqual(sendError(errorFromResponse(409, { detail: 'open_request_exists', request_id: 'r9' })), { kind: 'exists', requestId: 'r9', text: 'A request for this car is already open.' });
  assert.deepEqual(sendError(errorFromResponse(409, { detail: 'no_approver' })), { kind: 'no_approver', text: 'No one is set up to approve boots at this property yet.' });
  assert.equal(sendError(new TypeError('Failed to fetch')).kind, 'network');
  assert.match(sendError(new TypeError('Failed to fetch')).text, /photos are kept/);
  assert.deepEqual(sendError(errorFromResponse(422, { detail: 'notes_required' })), { kind: 'error', text: 'Add a note saying what is wrong.' });
  assert.equal(sendError(errorFromResponse(422, { detail: 'invalid_plate' })).text, 'Enter the plate, like ABC1234.');
  assert.equal(sendError(errorFromResponse(422, { detail: [{ msg: 'field required' }] })).text, "Couldn't send the request. Try again.");
  assert.equal(sendError(errorFromResponse(404, { detail: 'not_found' })).text, "You can't send boot requests at this property.");
  assert.equal(sendError(errorFromResponse(500, null)).kind, 'error');
});

test('sent request chips: the five statuses, local expiry, a request whose email never went out', () => {
  assert.deepEqual(requestStatus(req(), NOW), { key: 'wait', text: 'Waiting for the office' });
  assert.deepEqual(requestStatus(req({ expires_at: at(-1) }), NOW), { key: 'muted', text: 'Expired' });
  assert.deepEqual(requestStatus(req({ status: 'approved' }), NOW), { key: 'pass', text: 'Approved: go ahead' });
  assert.deepEqual(requestStatus(req({ status: 'denied' }), NOW), { key: 'none', text: 'Denied: do not boot' });
  assert.deepEqual(requestStatus(req({ status: 'expired' }), NOW), { key: 'muted', text: 'Expired' });
  assert.deepEqual(requestStatus(req({ status: 'cancelled', email_status: 'sent' }), NOW), { key: 'muted', text: 'No longer needed' });
  assert.deepEqual(requestStatus(req({ status: 'cancelled', email_status: 'failed' }), NOW), { key: 'none', text: 'Not sent' });
});

test('the decided line says who answered, how and when, or why it closed', () => {
  assert.equal(decidedLine(req(), NOW), 'The office has until 6:15 PM to answer. No answer means no boot.');
  assert.equal(decidedLine(req({ status: 'approved', decided_at: at(-10), decided_by: 'Kurt Romondt', decided_via: 'email' }), NOW), 'Approved 3:35 PM by Kurt Romondt, by email.');
  assert.equal(decidedLine(req({ status: 'denied', decided_at: at(-10), decided_by: 'Kurt', decided_via: 'dashboard' }), NOW), 'Denied 3:35 PM by Kurt, on the dashboard.');
  assert.equal(decidedLine(req({ status: 'denied' }), NOW), 'Denied.');
  assert.equal(decidedLine(req({ status: 'expired', expires_at: at(-5) }), NOW), 'The office did not answer by 3:40 PM. Do not boot.');
  assert.equal(decidedLine(req({ expires_at: at(-5) }), NOW), 'The office did not answer by 3:40 PM. Do not boot.');
  assert.equal(decidedLine(req({ status: 'cancelled', decided_at: at(-2) }), NOW), 'Closed 3:43 PM: the car has a parking pass now or has left. Do not boot.');
  assert.equal(decidedLine(req({ status: 'cancelled', email_status: 'failed' }), NOW), "The email to the office didn't go out. Send the request again.");
  for (const s of ['pending', 'approved', 'denied', 'expired', 'cancelled']) {
    const line = decidedLine(req({ status: s, decided_by: 'Kurt', decided_at: at(-1) }), NOW) + requestStatus(req({ status: s }), NOW).text;
    assert.doesNotMatch(line, BANNED);
    assert.doesNotMatch(line, MONEY);
  }
});

test('the sent list: junk dropped, newest first, a just-sent request replaces its old copy', () => {
  const list = cleanSent({ requests: [req({ id: 'old', requested_at: at(-90) }), null, { status: 'pending' }, req({ id: 'new', requested_at: at(-5) })] });
  assert.deepEqual(list.map(r => r.id), ['new', 'old']);
  assert.deepEqual(cleanSent(undefined), []);
  const up = upsertSent(list, req({ id: 'old', requested_at: at(-90), status: 'approved' }));
  assert.deepEqual(up.map(r => [r.id, r.status]), [['new', 'pending'], ['old', 'approved']]);
  assert.deepEqual(upsertSent(null, req({ id: 'x', requested_at: at(0) })).map(r => r.id), ['x']);
});

test('the property picker starts on the only property, else the remembered one still listed', () => {
  assert.equal(defaultPropertyId([{ id: 'p1', name: 'A' }]), 'p1');
  assert.equal(defaultPropertyId([{ id: 'p1' }, { id: 'p2' }], 'p2'), 'p2');
  assert.equal(defaultPropertyId([{ id: 'p1' }, { id: 'p2' }], 'gone'), '');
  assert.equal(defaultPropertyId([{ id: 'p1' }, { id: 'p2' }]), '');
  assert.equal(defaultPropertyId(null), '');
});

test('flash and load errors', () => {
  assert.equal(sentFlash(req(), 'x', NOW), "Sent the request for PNX4821. The office has until 6:15 PM to answer; no answer means no boot. You'll get an email when they decide.");
  assert.equal(sentFlash(null, 'abc123', NOW), "Sent the request for ABC123. No answer means no boot. You'll get an email when they decide.");
  assert.equal(loadErrorText(new TypeError('Failed to fetch'), 'the cars'), "Couldn't load the cars: no connection. Try again.");
  assert.equal(loadErrorText(errorFromResponse(404, { detail: 'not_found' }), 'the cars'), "You can't send boot requests at this property.");
  assert.equal(loadErrorText(errorFromResponse(500, null), 'the sent requests'), "Couldn't load the sent requests. Try again.");
});

test('candidatePhotoLabel: the camera word for the Enforcement tab, none on LotLogic\'s property screen', () => {
  assert.equal(candidatePhotoLabel('PNX4821'), 'Open the camera photo of PNX4821 full screen');
  assert.equal(candidatePhotoLabel('PNX4821', { cameraFree: false }), 'Open the camera photo of PNX4821 full screen');
  const free = candidatePhotoLabel('PNX4821', { cameraFree: true });
  assert.equal(free, 'Open the photo of PNX4821 full screen');
  assert.doesNotMatch(free, /camera/i);
});

// ── Boot requests, the sending side (2026-11-30) ──────────────
//
// Spec: lotlogic-backend docs/superpowers/specs/2026-11-30-boot-requests-design.md.
// LotLogic's admins and boot agents ask a property office about one car from
// the Enforcement tab: pick a car seen in the last 24 hours (or type its
// plate), take or upload 1-8 photos, pick a reason, add notes, send. The office
// answers by email or on its Today screen; no answer by the deadline means no
// boot. This is the pure half of pages/enforcement/BootRequestsSection.jsx;
// `scripts/bootSender.test.mjs` covers it. The office's half (decide, the
// request's photos) is lib/bootRequests.js, reused here.
//
// Copy rule (CLAUDE.md): only "parking pass", "the car", "our boot team";
// never a fee or an amount.

import { BOOT_REASONS, isPastDeadline } from './bootRequests.js';
import { fmtETClock, fmtETStamp, normalizePlate } from './holdTime.js';

/** The backend's limits (services/boot_requests.py MIN_PHOTOS / MAX_PHOTOS / NOTES_MAX). */
export const MAX_PHOTOS = 8;
export const NOTES_MAX = 1000;
/** The candidates window, in hours: cars seen since then. */
export const CANDIDATE_HOURS = 24;
/** How often the sent list is read again while the page is in view. */
export const SENT_REFRESH_MS = 30000;

const str = (v) => String(v ?? '').trim();
const ms = (v) => (typeof v === 'number' ? v : Date.parse(v ?? ''));
const etDay = (t) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(t));

/** "3:41 PM" today in Charlotte, else "Sat Nov 28, 9:10 PM"; '' without a time. */
export function whenLabel(iso, now = Date.now()) {
  const t = ms(iso);
  if (!Number.isFinite(t)) return '';
  return etDay(t) === etDay(now) ? fmtETClock(t) : fmtETStamp(t);
}

/** The reason picker's options, in the backend's order. */
export function reasonOptions() {
  return Object.entries(BOOT_REASONS).map(([key, label]) => ({ key, label }));
}

// ── the cars seen ──────────────────────────────────────────────

/** The candidates the route answered, junk dropped (no plate, not an object). */
export function cleanCandidates(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.candidates) ? raw.candidates : [];
  return list.filter(c => c && typeof c === 'object' && normalizePlate(c.normalized_plate || c.plate).length >= 2);
}

/** A candidate's plate as read, else its normalized form. */
export function candidatePlate(c) {
  return str(c?.plate) || normalizePlate(c?.normalized_plate);
}

/** `{key, text}`: the car's parking pass, for the status chip (`key` is an .oc-chip tone). */
export function candidateStatus(c, now = Date.now()) {
  switch (c?.status) {
    case 'visitor_pass': {
      const until = whenLabel(c.pass_valid_until, now);
      return { key: 'pass', text: until ? `Parking pass until ${until}` : 'Parking pass' };
    }
    case 'pass_expired': {
      const at = whenLabel(c.pass_valid_until, now);
      return { key: 'soon', text: at ? `Parking pass expired ${at}` : 'Parking pass expired' };
    }
    case 'awaiting_office':
      return { key: 'wait', text: 'Waiting for office approval' };
    default:
      return { key: 'none', text: 'No parking pass' };
  }
}

/**
 * The chip for a request already open on this car, or null. An open request
 * whose deadline has passed on this clock is not open any more.
 */
export function openRequestChip(c, now = Date.now()) {
  const open = c?.open_request;
  if (!open || typeof open !== 'object') return null;
  if (open.status === 'approved') return { key: 'pass', text: 'Approved: go ahead' };
  if (open.status !== 'pending' || isPastDeadline(open, now)) return null;
  return { key: 'boot', text: 'Request waiting for the office' };
}

/** "First seen 2:58 PM · last seen 3:41 PM" (one time when both are the same minute). */
export function seenLine(c, now = Date.now()) {
  const first = whenLabel(c?.first_seen_at, now);
  const last = whenLabel(c?.last_seen_at, now);
  if (first && last && first !== last) return `First seen ${first} · last seen ${last}`;
  if (last || first) return `Seen ${last || first}`;
  return '';
}

/** The reason that matches what the camera knows, preselected in the sheet ('' for none). */
export function suggestedReason(c) {
  if (c?.status === 'no_pass') return 'no_pass';
  if (c?.status === 'pass_expired') return 'expired_pass';
  return '';
}

/** The candidates whose plate holds what was typed (spaces, dashes and case ignored). */
export function filterCandidates(list, q) {
  const needle = normalizePlate(q);
  const rows = Array.isArray(list) ? list : [];
  if (!needle) return rows;
  return rows.filter(c => normalizePlate(c?.normalized_plate || c?.plate).includes(needle));
}

/** A candidate's camera photo for the full-screen viewer, or null without one. */
export function candidatePhoto(c, now = Date.now()) {
  const url = str(c?.camera_photo_url);
  if (!url) return null;
  const plate = candidatePlate(c);
  return {
    key: `cand:${normalizePlate(c.normalized_plate || c.plate)}`, url, plate,
    at: c.last_seen_at ?? null, status: candidateStatus(c, now),
  };
}

/**
 * The name of a car card's photo button. `cameraFree` (LotLogic's property
 * screen, where Gabe wants no camera anywhere, 2026-11-30) drops the word;
 * the Enforcement tab keeps it.
 */
export function candidatePhotoLabel(plate, { cameraFree = false } = {}) {
  return `Open the ${cameraFree ? '' : 'camera '}photo of ${plate} full screen`;
}

/** Every candidate's camera photo, in list order: the viewer swipes car to car. */
export function candidatePhotos(list, now = Date.now()) {
  return (Array.isArray(list) ? list : []).map(c => candidatePhoto(c, now)).filter(Boolean);
}

// ── the photos in the sheet ────────────────────────────────────

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp|tiff?)$/i;
/** Whether a chosen file is a photo (its type, else its name). */
export function isPhotoFile(file) {
  const type = str(file?.type).toLowerCase();
  if (type) return type.startsWith('image/');
  return IMAGE_EXT.test(str(file?.name));
}

/**
 * Add chosen files to the sheet's photos, up to MAX_PHOTOS. Each new photo
 * starts uploading: `{id, file, status: 'uploading', loaded, total, key, error}`.
 * `dropped` didn't fit; `notPhotos` weren't photos and were left out.
 */
export function addPhotos(items, files, makeId) {
  const list = Array.isArray(items) ? items : [];
  const chosen = Array.from(files || []);
  const photos = chosen.filter(isPhotoFile);
  const room = Math.max(0, MAX_PHOTOS - list.length);
  const taken = photos.slice(0, room);
  return {
    items: [...list, ...taken.map(file => ({
      id: makeId(), file, status: 'uploading', loaded: 0, total: Number(file?.size) || 0, key: null, error: '',
    }))],
    dropped: photos.length - taken.length,
    notPhotos: chosen.length - photos.length,
  };
}

/** The line said when files were left out, or ''. */
export function addPhotosNote({ dropped = 0, notPhotos = 0 } = {}) {
  const parts = [];
  if (dropped > 0) parts.push(`Only ${MAX_PHOTOS} photos fit, so ${dropped === 1 ? '1 was' : `${dropped} were`} left out.`);
  if (notPhotos > 0) parts.push(`${notPhotos === 1 ? '1 file was' : `${notPhotos} files were`} not a photo and ${notPhotos === 1 ? 'was' : 'were'} left out.`);
  return parts.join(' ');
}

export const patchPhoto = (items, id, patch) => (Array.isArray(items) ? items : []).map(p => (p.id === id ? { ...p, ...patch } : p));
export const removePhoto = (items, id) => (Array.isArray(items) ? items : []).filter(p => p.id !== id);

/** The uploaded photos' keys, in the order they were added. */
export function photoKeys(items) {
  return (Array.isArray(items) ? items : []).filter(p => p.status === 'done' && p.key).map(p => p.key);
}

/** 0-100: how much of one photo has gone up. */
export function photoPercent(p) {
  if (p?.status === 'done') return 100;
  const total = Number(p?.total) || 0;
  if (!total) return 0;
  return Math.max(0, Math.min(99, Math.floor((Number(p.loaded) || 0) * 100 / total)));
}

/** "2 of 8 photos". */
export function photosCountLine(items) {
  const n = Array.isArray(items) ? items.length : 0;
  return `${n} of ${MAX_PHOTOS} photo${MAX_PHOTOS === 1 ? '' : 's'}`;
}

/** What one photo's upload error means, from the backend's answer or the network. */
export function uploadErrorText(err) {
  const status = err?.status;
  const code = err?.code;
  if (err?.network || err?.timeout || (!status && !code)) return "Didn't upload: no connection. Tap Retry.";
  if (status === 413 || code === 'too_large') return 'This photo is too big (10 MB at most). Take it again.';
  if (code === 'unsupported_type' || status === 400 || status === 415) return "This file can't be read as a photo. Take it again.";
  if (status === 404) return "You can't send boot requests at this property.";
  return "Didn't upload. Tap Retry.";
}

// ── the sheet: can it be sent, and what is sent ────────────────

/**
 * `{ready, line}` for the Send button: what is still needed, or why it must
 * wait. A photo still uploading, or one that failed, holds the request up: the
 * office gets exactly the photos on screen.
 */
export function sendState({ plate, reason, notes, photos } = {}) {
  const list = Array.isArray(photos) ? photos : [];
  const missing = [];
  if (normalizePlate(plate).length < 2) missing.push('the plate');
  if (!list.length) missing.push('a photo');
  if (!Object.prototype.hasOwnProperty.call(BOOT_REASONS, reason || '')) missing.push('a reason');
  else if (reason === 'other' && !str(notes)) missing.push('a note saying what is wrong');
  if (missing.length) return { ready: false, line: `Still needed: ${missing.join(', ')}.` };
  if (str(notes).length > NOTES_MAX) return { ready: false, line: `Notes are too long (${NOTES_MAX.toLocaleString('en-US')} characters at most).` };
  if (list.some(p => p.status === 'uploading')) return { ready: false, line: 'Photos are still uploading…' };
  if (list.some(p => p.status !== 'done' || !p.key)) return { ready: false, line: "Retry or remove the photos that didn't upload." };
  return { ready: true, line: '' };
}

/** `POST /boot-approvals`'s body. */
export function sendBody({ propertyId, plate, sessionId = null, reason, notes, photos }) {
  const body = { property_id: propertyId, plate: str(plate).toUpperCase(), reason, photo_keys: photoKeys(photos) };
  if (sessionId) body.session_id = sessionId;
  const n = str(notes);
  if (n) body.notes = n;
  return body;
}

const SEND_422 = {
  invalid_plate: 'Enter the plate, like ABC1234.',
  notes_required: 'Add a note saying what is wrong.',
  notes_too_long: `Notes are too long (${NOTES_MAX.toLocaleString('en-US')} characters at most).`,
  photos_required: 'Add at least one photo.',
  too_many_photos: `${MAX_PHOTOS} photos at most.`,
  invalid_photo: "A photo didn't upload properly. Remove it and add it again.",
  invalid_reason: 'Pick a reason.',
  invalid_session: "This visit doesn't match the plate any more. Close this and pick the car again.",
};

/**
 * What a failed send means: `{kind, text, requestId?}`. `exists`: a request is
 * already open on this car (the sheet shows it); `no_approver`: nobody at the
 * property can answer yet; `network`: nothing reached LotLogic, the photos are
 * kept; `error`: anything else, retryable.
 */
export function sendError(err) {
  const status = err?.status;
  const code = err?.code;
  if (!status) return { kind: 'network', text: "Couldn't reach LotLogic. Check your connection and try again. Your photos are kept." };
  if (status === 409 && code === 'open_request_exists') {
    const id = err?.body?.request_id;
    return { kind: 'exists', requestId: id == null ? null : String(id), text: 'A request for this car is already open.' };
  }
  if (status === 409 && code === 'no_approver') {
    return { kind: 'no_approver', text: 'No one is set up to approve boots at this property yet.' };
  }
  if (status === 422 && SEND_422[code]) return { kind: 'error', text: SEND_422[code] };
  if (status === 404 || status === 403) return { kind: 'error', text: "You can't send boot requests at this property." };
  return { kind: 'error', text: "Couldn't send the request. Try again." };
}

// ── the sent list ──────────────────────────────────────────────

/**
 * `{key, text}` for a sent request's chip. A pending request past its deadline
 * on this clock is reported expired (the server says so at its next read). A
 * request closed because its email never went out is "Not sent": the plate is
 * free to send again.
 */
export function requestStatus(req, now = Date.now()) {
  const s = req?.status;
  if (s === 'pending') return isPastDeadline(req, now) ? { key: 'muted', text: 'Expired' } : { key: 'wait', text: 'Waiting for the office' };
  if (s === 'approved') return { key: 'pass', text: 'Approved: go ahead' };
  if (s === 'denied') return { key: 'none', text: 'Denied: do not boot' };
  if (s === 'expired') return { key: 'muted', text: 'Expired' };
  if (s === 'cancelled') return req?.email_status === 'failed' ? { key: 'none', text: 'Not sent' } : { key: 'muted', text: 'No longer needed' };
  return { key: 'muted', text: 'Unknown' };
}

/** What happened to a sent request, in one line: who answered and when, or why it closed. */
export function decidedLine(req, now = Date.now()) {
  const s = req?.status;
  const expires = whenLabel(req?.expires_at, now);
  if (s === 'pending' && !isPastDeadline(req, now)) {
    return expires ? `The office has until ${expires} to answer. No answer means no boot.` : 'No answer means no boot.';
  }
  if (s === 'approved' || s === 'denied') {
    const when = whenLabel(req?.decided_at, now);
    const by = str(req?.decided_by);
    const via = req?.decided_via === 'email' ? 'by email' : req?.decided_via === 'dashboard' ? 'on the dashboard' : '';
    return `${s === 'approved' ? 'Approved' : 'Denied'}${when ? ` ${when}` : ''}${by ? ` by ${by}` : ''}${via ? `, ${via}` : ''}.`;
  }
  if (s === 'expired' || s === 'pending') {
    return expires ? `The office did not answer by ${expires}. Do not boot.` : 'The office did not answer. Do not boot.';
  }
  if (s === 'cancelled') {
    if (req?.email_status === 'failed') return "The email to the office didn't go out. Send the request again.";
    const when = whenLabel(req?.decided_at, now);
    return `Closed${when ? ` ${when}` : ''}: the car has a parking pass now or has left. Do not boot.`;
  }
  return '';
}

/** The sent requests the route answered, junk dropped, newest first. */
export function cleanSent(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.requests) ? raw.requests : [];
  return list
    .filter(r => r && typeof r === 'object' && r.id != null)
    .slice()
    .sort((a, b) => (ms(b.requested_at) || 0) - (ms(a.requested_at) || 0));
}

/** Put one request (just sent, or just read) into the list in place of the same id. */
export function upsertSent(list, req) {
  if (!req || req.id == null) return cleanSent(list);
  return cleanSent([req, ...(Array.isArray(list) ? list : []).filter(r => String(r?.id) !== String(req.id))]);
}

/** The property the picker starts on: the only one, else the remembered one if it is still listed. */
export function defaultPropertyId(properties, remembered = '') {
  const list = Array.isArray(properties) ? properties.filter(p => p && p.id != null) : [];
  if (list.length === 1) return String(list[0].id);
  const r = str(remembered);
  return r && list.some(p => String(p.id) === r) ? r : '';
}

/** The line under the section after a request goes out. */
export function sentFlash(req, plate = '', now = Date.now()) {
  const p = str(req?.plate) || str(plate).toUpperCase() || 'the car';
  const until = whenLabel(req?.expires_at, now);
  const deadline = until ? `The office has until ${until} to answer; no answer means no boot.` : 'No answer means no boot.';
  return `Sent the request for ${p}. ${deadline} You'll get an email when they decide.`;
}

/** A list read that failed: what to say over the list (`what`: "the cars", "the sent requests"). */
export function loadErrorText(err, what) {
  if (!err?.status) return `Couldn't load ${what}: no connection. Try again.`;
  if (err.status === 404 || err.status === 403) return "You can't send boot requests at this property.";
  return `Couldn't load ${what}. Try again.`;
}

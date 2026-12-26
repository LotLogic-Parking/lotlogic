// ── Boot requests: LotLogic asks the office about one car (2026-11-30) ──
//
// Spec: lotlogic-backend docs/superpowers/specs/2026-11-30-boot-requests-design.md.
// Our boot team sends the office a request about one car (photos, a reason,
// notes); the office approves or denies it on Today ("Needs your answer") or
// from the email. No answer by the deadline means no boot. This is the pure
// half of the Today card; `scripts/bootRequests.test.mjs` covers it.
//
// Copy rule (CLAUDE.md): only "parking pass", "the car", "our boot team";
// never a fee or an amount.

import { fmtETClock, fmtETStamp } from './holdTime.js';

/** Reason key → what the office reads (the backend's list; it sends `reason_label` too). */
export const BOOT_REASONS = Object.freeze({
  no_pass: 'No parking pass',
  expired_pass: 'Parking pass expired',
  assigned_space: 'Parked in an assigned or reserved space',
  fire_lane: 'Fire lane',
  accessible_space: 'Accessible space without a placard',
  blocking: 'Blocking a driveway, dumpster or another car',
  dumping: 'Dumping garbage near the bin',
  abandoned: 'Abandoned or inoperable',
  other: 'Other',
});

const str = (v) => String(v ?? '').trim();
const ms = (v) => Date.parse(v ?? '');

export function reasonLabel(req) {
  return str(req?.reason_label) || BOOT_REASONS[req?.reason] || BOOT_REASONS.other;
}

/** True when the deadline has passed on this device's clock (the server says `expired` at its next read). */
export function isPastDeadline(req, now = Date.now()) {
  const t = ms(req?.expires_at);
  return Number.isFinite(t) && t <= now;
}

/**
 * The requests that need an answer, most urgent (soonest deadline) first.
 * Anything not `pending` is left out; so is a malformed row.
 */
export function pendingBootRequests(requests) {
  return (Array.isArray(requests) ? requests : [])
    .filter(r => r && typeof r === 'object' && r.id != null && r.status === 'pending')
    .sort((a, b) => (ms(a.expires_at) || Infinity) - (ms(b.expires_at) || Infinity));
}

/**
 * The deadline line beside the "Boot request" tag. `audience` 'lotlogic'
 * (LotLogic's own Today, where the office answers and LotLogic waits): "if
 * the office does not answer" instead of "if you do nothing".
 */
export function expiryLine(req, now = Date.now(), { audience = 'office' } = {}) {
  if (isPastDeadline(req, now)) return 'Expired · the car will not be booted';
  const lotlogic = audience === 'lotlogic';
  const t = ms(req?.expires_at);
  if (!Number.isFinite(t)) return lotlogic ? 'The car will not be booted unless the office approves' : 'The car will not be booted unless you approve';
  const sameDay = t - now < 20 * 3600000;
  return `Expires ${sameDay ? fmtETClock(t) : fmtETStamp(t)} ${lotlogic ? 'if the office does not answer' : 'if you do nothing'} · the car will not be booted`;
}

/** "Sent 2:58 PM by Victor · last seen 3:41 PM": who asked and when, and when the camera last saw the car. */
export function sentLine(req) {
  const parts = [];
  const sent = ms(req?.requested_at);
  const by = str(req?.requested_by_name);
  if (Number.isFinite(sent)) parts.push(`Sent ${fmtETClock(sent)}${by ? ` by ${by}` : ''}`);
  else if (by) parts.push(`Sent by ${by}`);
  const seen = ms(req?.last_seen_at);
  if (Number.isFinite(seen)) parts.push(`last seen ${fmtETClock(seen)}`);
  return parts.join(' · ');
}

/** `GET /boot-approvals/{id}/photos/{i}`: the backend route, loaded with the session's Bearer header (Photo.jsx). */
export function bootPhotoPath(id, i) {
  return `/boot-approvals/${encodeURIComponent(String(id))}/photos/${encodeURIComponent(String(i))}`;
}

/**
 * The request's photos for the viewer: our boot team's first (0 …
 * photo_count-1), then the camera's. Each `{key, url, plate, camera, at}`.
 */
export function bootPhotos(req) {
  if (!req || req.id == null) return [];
  const n = Number.isInteger(req.photo_count) && req.photo_count > 0 ? Math.min(req.photo_count, 8) : 0;
  const plate = str(req.plate);
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({ key: `boot:${req.id}:${i}`, url: bootPhotoPath(req.id, i), plate, label: 'Photo from our boot team', at: req.requested_at ?? null });
  }
  if (req.has_camera_photo) {
    out.push({ key: `boot:${req.id}:camera`, url: bootPhotoPath(req.id, 'camera'), plate, at: req.last_seen_at ?? null });
  }
  return out;
}

/** What the confirm sheet says, by decision. */
export function decisionCopy(decision, req, propertyName = '') {
  const plate = str(req?.plate) || 'this car';
  const where = propertyName ? ` at ${propertyName}` : '';
  if (decision === 'approve') {
    return {
      title: `Approve the boot for ${plate}?`,
      body: `Our boot team may boot ${plate}${where}. Your answer is final and cannot be changed.`,
      confirm: 'Approve boot',
      busy: 'Approving…',
      done: `Approved. Our boot team may boot ${plate}.`,
    };
  }
  return {
    title: `Deny the boot for ${plate}?`,
    body: `${plate} will not be booted for this request. Your answer is final and cannot be changed.`,
    confirm: 'Deny',
    busy: 'Denying…',
    done: `Denied. ${plate} will not be booted.`,
  };
}

/**
 * What the office is told after its answer. The decide route answers 200 with
 * the request as it now stands, also when the answer did not change it: it
 * was answered first by email, it expired, or an approval was moot (the car
 * has a parking pass now, or it left) and the request was cancelled. Never
 * flips; the words say what is true.
 */
export function decisionOutcome(decision, request, req = null) {
  const plate = str(request?.plate ?? req?.plate) || 'The car';
  const asked = decision === 'approve' ? 'approved' : 'denied';
  const status = request?.status;
  if (!status || status === asked) return decisionCopy(decision, { plate }).done;
  if (status === 'cancelled') return `Not booted: ${plate} has a parking pass now or has left, so the request was closed.`;
  if (status === 'expired') return `This request had already expired. ${plate} will not be booted.`;
  const via = request?.decided_via === 'email' ? ' by email' : '';
  if (status === 'approved') return `Already approved${via}. Our boot team may boot ${plate}.`;
  if (status === 'denied') return `Already denied${via}. ${plate} will not be booted.`;
  return decisionCopy(decision, { plate }).done;
}

/** The decide route's errors that mean "someone or the clock already answered": close and read again. */
const GONE = new Set(['already_decided', 'not_pending', 'expired', 'moot', 'cancelled', 'request_expired', 'decided']);

/**
 * `{gone, text}` for a failed decision. `gone`: the request is no longer
 * waiting (answered by email, expired, withdrawn); the page reads the list
 * again and says so. Anything else stays in the sheet to retry.
 */
export function decisionError(err) {
  const status = err?.status;
  const code = err?.code;
  if (status === 404 || status === 409 || status === 410 || GONE.has(code)) {
    return { gone: true, text: 'This request was already answered or has expired.' };
  }
  if (status === 403) return { gone: false, text: 'Only an admin or manager of this property can answer a boot request.' };
  return { gone: false, text: "Couldn't send your answer. Try again." };
}

/**
 * The header's enforcement status on Today: paused (a running pause), starts
 * (before go-live), or on. Null while the pauses have not loaded, so a pause
 * is never hidden behind a guessed "on".
 *
 * @param {object} p
 * @param {Array|null} p.banners  lib/pause.js `pauseBanners(pauses, now)`, null while loading
 * @param {boolean} p.beforeGoLive  officeToday.js `startsLater(goLive)`
 * @param {string} [p.goLiveLabel]  "Jan 1, 2027"
 */
export function enforcementStatus({ banners, beforeGoLive = false, goLiveLabel = '' }) {
  if (beforeGoLive && goLiveLabel) return { key: 'starts', text: `Enforcement starts ${goLiveLabel}` };
  if (!Array.isArray(banners)) return null;
  const running = banners.find(b => b?.kind === 'active');
  if (running) return { key: 'paused', text: running.title || 'Enforcement paused' };
  return { key: 'on', text: 'Enforcement on' };
}

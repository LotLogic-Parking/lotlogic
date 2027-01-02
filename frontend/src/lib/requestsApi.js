// ── Typed wrappers over the portal's HTTP API ────────────────
//
// One function per route, nothing else. Each returns the parsed JSON body and
// rethrows `apiFetch`'s error **untouched** — `.status`, `.message`, `.body`
// and `.code` all come from `errorFromResponse` in api.js, so a caller can
// branch on `err.code === 'active_hold_exists'` and read
// `err.body.request_id`. This module adds nothing to an error and swallows
// none: every call site decides what a failure means.
//
// Routes: `/apartment/requests*` (spec §8.3 `routers/tow_requests.py`),
// `/partner/lookup`, `/auth/signup*`, `/auth/verify-email`,
// `/auth/resend-verification`, `/auth/change-email`, `/properties/*/members*`,
// `/apartment/properties*`, `/partner/properties*`, `/partner/slack/*`,
// `/partner/team*` and the two public `/requests/action` entries.

import { API, apiFetch, errorFromResponse, getSessionToken } from './api.js';
import { xhrUpload } from '../shared/docCard.js';

const JSON_HEADERS = { 'content-type': 'application/json' };

/** `?a=1&b=2` from an object, skipping null / undefined / '' values. */
function query(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === null || v === undefined || v === '') continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

const seg = (id) => encodeURIComponent(String(id));

function get(path) {
  return apiFetch(path);
}
function send(method, path, body) {
  return apiFetch(path, {
    method,
    headers: JSON_HEADERS,
    body: JSON.stringify(body ?? {}),
  });
}
const post = (path, body) => send('POST', path, body);
const patch = (path, body) => send('PATCH', path, body);
const put = (path, body) => send('PUT', path, body);
const del = (path) => apiFetch(path, { method: 'DELETE' });

/** multipart — never set content-type by hand, the boundary comes from FormData. */
function upload(path, form) {
  return apiFetch(path, { method: 'POST', body: form });
}

// ── /apartment/requests ──────────────────────────────────────

/** POST /apartment/requests → `201 {request}` */
export const createRequest = (body) => post('/apartment/requests', body);

/** GET /apartment/requests → `{items, next_cursor}` */
export const listRequests = (params) => get(`/apartment/requests${query(params)}`);

/** GET /apartment/requests/{id} → `{request, events, deliveries, property}` */
export const getRequest = (id) => get(`/apartment/requests/${seg(id)}`);

/** POST /apartment/requests/{id}/extend `{duration_hours|expires_at}` */
export const extendRequest = (id, body) => post(`/apartment/requests/${seg(id)}/extend`, body);

/** POST /apartment/requests/{id}/remove `{note?}` */
export const removeRequest = (id, body) => post(`/apartment/requests/${seg(id)}/remove`, body);

/** POST /apartment/requests/{id}/reinstate `{duration_hours?, undo?}` */
export const reinstateRequest = (id, body) => post(`/apartment/requests/${seg(id)}/reinstate`, body);

/** POST /apartment/requests/{id}/ack — idempotent */
export const ackRequest = (id) => post(`/apartment/requests/${seg(id)}/ack`, {});

/** POST /apartment/requests/{id}/fulfill `{resolution, note?, photo_key?}` */
export const fulfillRequest = (id, body) => post(`/apartment/requests/${seg(id)}/fulfill`, body);

/** POST /apartment/requests/{id}/decline `{reason}` */
export const declineRequest = (id, body) => post(`/apartment/requests/${seg(id)}/decline`, body);

/** POST /apartment/requests/uploads — multipart `file`, `property_id` → `{photo_key}` */
export function uploadPhoto(file, propertyId) {
  const form = new FormData();
  form.append('file', file);
  form.append('property_id', propertyId);
  return upload('/apartment/requests/uploads', form);
}

/**
 * GET /apartment/requests/{id}/photo → a Blob.
 * Not `apiFetch`: the route streams an image, and an `<img src>` cannot carry
 * a Bearer header, so the caller turns this into an object URL (and revokes
 * it). Errors are built by the same `errorFromResponse` so a caller branches
 * on `.status` exactly as everywhere else.
 */
export async function fetchRequestPhoto(id) {
  const token = getSessionToken();
  const r = await fetch(`${API}/apartment/requests/${seg(id)}/photo`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!r.ok) {
    let body = null;
    try { body = await r.json(); } catch { /* an image route may answer non-JSON */ }
    throw errorFromResponse(r.status, body);
  }
  return r.blob();
}

/** POST /apartment/requests/read-plate — multipart `file`, `property_id` (phase 1b) */
export function readPlate(file, propertyId) {
  const form = new FormData();
  form.append('file', file);
  form.append('property_id', propertyId);
  return upload('/apartment/requests/read-plate', form);
}

// ── /partner/lookup ──────────────────────────────────────────

/** GET /partner/lookup?plate=&property_id= */
export const lookupPlate = (params) => get(`/partner/lookup${query(params)}`);

// ── /auth/signup* and email verification ─────────────────────

/** GET /auth/signup/context?slug= → `{partner, partners}` */
export const signupContext = (slug) => get(`/auth/signup/context${query({ slug })}`);

/** GET /auth/signup/match?slug&place_id&name&address_line1&postal_code */
export const signupMatch = (params) => get(`/auth/signup/match${query(params)}`);

/** POST /auth/signup → one of the three §3.6 bodies */
export const signup = (body) => post('/auth/signup', body);

/** POST /auth/verify-email `{code}` */
export const verifyEmail = (body) => post('/auth/verify-email', body);

/** POST /auth/resend-verification — 429 `resend_cooldown {retry_after}` */
export const resendVerification = (body) => post('/auth/resend-verification', body);

/** POST /auth/change-email `{email}` */
export const changeEmail = (body) => post('/auth/change-email', body);

// ── /properties/{id}/members* ────────────────────────────────

/** GET /properties/{id}/members */
export const listMembers = (propertyId) => get(`/properties/${seg(propertyId)}/members`);

/** POST /properties/{id}/members/invite `{email, name, role, admin?}` */
export const inviteMember = (propertyId, body) => post(`/properties/${seg(propertyId)}/members/invite`, body);

/** PATCH /properties/{id}/members/{account_id} `{role?, admin?}` */
export const updateMember = (propertyId, accountId, body) =>
  patch(`/properties/${seg(propertyId)}/members/${seg(accountId)}`, body);

/** DELETE /properties/{id}/members/{account_id} — `status='removed'`, 409 `last_admin` */
export const removeMember = (propertyId, accountId) =>
  del(`/properties/${seg(propertyId)}/members/${seg(accountId)}`);

/** POST /properties/{id}/members/{account_id}/approve */
export const approveMember = (propertyId, accountId) =>
  post(`/properties/${seg(propertyId)}/members/${seg(accountId)}/approve`, {});

/** POST /properties/{id}/members/{account_id}/decline */
export const declineMember = (propertyId, accountId) =>
  post(`/properties/${seg(propertyId)}/members/${seg(accountId)}/decline`, {});

/** POST /properties/{id}/members/join — the in-app "That's mine — ask to join" */
export const joinProperty = (propertyId) => post(`/properties/${seg(propertyId)}/members/join`, {});

/** POST /properties/{id}/members/join/resend — re-notifies the approvers (once per 24 h) */
export const resendJoinRequest = (propertyId) => post(`/properties/${seg(propertyId)}/members/join/resend`, {});

// ── /apartment/properties* ───────────────────────────────────

/** POST /apartment/properties → `201 {property}` / 409 `duplicate {candidates}` */
export const createApartmentProperty = (body) => post('/apartment/properties', body);

/** PATCH /apartment/properties/{id} — name / address / notes only */
export const updateApartmentProperty = (id, body) => patch(`/apartment/properties/${seg(id)}`, body);

/** POST /apartment/properties/{id}/archive — soft delete */
export const archiveApartmentProperty = (id) => post(`/apartment/properties/${seg(id)}/archive`, {});

// ── /partner/properties* ─────────────────────────────────────

/** GET /partner/properties?verification_status=pending */
export const listPartnerProperties = (params) => get(`/partner/properties${query(params)}`);

/** POST /partner/properties/{id}/verify */
export const verifyPartnerProperty = (id) => post(`/partner/properties/${seg(id)}/verify`, {});

/** POST /partner/properties/{id}/reject `{reason}` */
export const rejectPartnerProperty = (id, body) => post(`/partner/properties/${seg(id)}/reject`, body);

// ── /apartment/passes/lot-status and /timeline (task F7) ─────

/**
 * GET /apartment/passes/lot-status?property_id= → the state of the lot: counts,
 * `do_not_tow`, `towable`, `expiring_soon`, `recent`, `open_requests`.
 * Plates, cars and times only - never a name, unit, phone or document.
 */
export const getLotStatus = (propertyId) =>
  get(`/apartment/passes/lot-status${query({ property_id: propertyId })}`);

/** GET /apartment/passes/timeline?property_id=&plate= → `{plate, events}`, newest first. */
export const getPlateTimeline = (propertyId, plate) =>
  get(`/apartment/passes/timeline${query({ property_id: propertyId, plate })}`);

// ── /apartment/passes/history, /presence, /metrics ──
//
// The manager's activity reads (manager-dashboard-build-plan B1–B4). Each is
// scoped to one property; a tow-partner session gets the same shapes without
// `name` / `unit`, and the tabs render without them.

/** GET /apartment/passes/history?property_id=&plate=|unit=|name= → `{entries}` (cap 100). At least one of the three. */
export const getPassHistory = (propertyId, { plate, unit, name } = {}) =>
  get(`/apartment/passes/history${query({ property_id: propertyId, plate, unit, name })}`);

/** GET /apartment/passes/permits?property_id= → `{residents, guests}` — the approval queue's payload */
export const getPermits = (propertyId) =>
  get(`/apartment/passes/permits${query({ property_id: propertyId })}`);

/** GET /apartment/passes/presence?property_id= → `{has_cameras, counts, on_property, recent_exits}` */
export const getPresence = (propertyId) =>
  get(`/apartment/passes/presence${query({ property_id: propertyId })}`);


/**
 * GET /apartment/properties/{id}/summary → `{tows_this_week, boots_this_week,
 * pending_registration_count, go_live_date}` — the office's Today tiles.
 * "This week" is Monday 00:00 in Charlotte to now; a tow or boot counts once.
 */
export const getPropertySummary = (propertyId) => get(`/apartment/properties/${seg(propertyId)}/summary`);

// ── Enforcement pauses (spec 2026-11-16 Part 3, backend contract C) ──
// Each answers `{pause}` (or `{pauses}`); refusals carry `err.code` (e.g.
// `too_long`, `overlaps` with `err.body.earliest_start_local`).

/** GET /apartment/properties/{id}/pauses → `{pauses}`: this property's active and scheduled pauses. */
export const listPauses = (propertyId) => get(`/apartment/properties/${seg(propertyId)}/pauses`);

/** GET /apartment/pauses → `{pauses}`: every active or scheduled pause the caller can see. */
export const listAllPauses = () => get('/apartment/pauses');

/** POST /apartment/properties/{id}/pauses `{starts_at|null, ends_at, reason|null}` → 201 (or a repeat's 200) `{pause}` */
export const createPause = (propertyId, body) => post(`/apartment/properties/${seg(propertyId)}/pauses`, body);

/** POST /apartment/properties/{id}/pauses/{pause}/end → `{pause}` (End now; an active pause only) */
export const endPause = (propertyId, pauseId) => post(`/apartment/properties/${seg(propertyId)}/pauses/${seg(pauseId)}/end`, {});

/** POST /apartment/properties/{id}/pauses/{pause}/cancel → `{pause}` (a scheduled pause only) */
export const cancelPause = (propertyId, pauseId) => post(`/apartment/properties/${seg(propertyId)}/pauses/${seg(pauseId)}/cancel`, {});

// ── Boot requests (lotlogic-backend spec 2026-11-30 boot requests) ──
// Our boot team asks the office about one car; the office answers on Today.
// The routes may not be deployed yet: a caller treats any error as "nothing to
// show" (Today hides the section), never as a broken page.

/** GET /boot-approvals?property_id=&status= → `{requests}` newest first (office: its own property). */
export const listBootRequests = (propertyId, status) =>
  get(`/boot-approvals${query({ property_id: propertyId, status })}`);

/** POST /boot-approvals/{id}/decide `{decision: 'approve'|'deny', note?}` → `{request}` (office admin / manager). */
export const decideBootRequest = (id, body) => post(`/boot-approvals/${seg(id)}/decide`, body);

// The sending side: LotLogic's admins and boot agents (the Enforcement tab).

/** GET /boot-approvals/candidates?property_id=&hours= → `{candidates}`: cars seen without an active parking pass, newest first. */
export const listBootCandidates = (propertyId, hours) =>
  get(`/boot-approvals/candidates${query({ property_id: propertyId, hours })}`);

/** GET /boot-approvals/plate-check?property_id=&plate= → `{plate, property_name, strip_mall, verdict, detail, suggestions?}`: the boot agent's curb check. */
export const checkBootPlate = (propertyId, plate) =>
  get(`/boot-approvals/plate-check${query({ property_id: propertyId, plate })}`);

/** POST /boot-approvals `{property_id, plate, session_id?, reason, notes?, photo_keys}` → `201 {request}`. */
export const createBootRequest = (body) => post('/boot-approvals', body);

/**
 * POST /boot-approvals/uploads — multipart `file`, `property_id` → `{photo_key}`.
 * Through XMLHttpRequest, not `apiFetch`, for the upload's progress
 * (`onProgress(loaded, total)`); the session's Bearer header goes with it, a
 * 401 signs out exactly as `apiFetch` does, and any other failure throws the
 * same `errorFromResponse` error (a dropped connection throws with `.network`).
 */
export async function uploadBootRequestPhoto(file, propertyId, { onProgress } = {}) {
  const form = new FormData();
  form.append('file', file, (file && file.name) || 'photo.jpg');
  form.append('property_id', propertyId);
  const token = getSessionToken();
  const { status, body } = await xhrUpload(`${API}/boot-approvals/uploads`, form, {
    onProgress, timeoutMs: 120000, headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (status === 401) {
    try { localStorage.removeItem('lotlogic_session'); } catch { /* storage may be blocked */ }
    window.dispatchEvent(new CustomEvent('lotlogic:auth-expired'));
  }
  if (status < 200 || status >= 300) throw errorFromResponse(status, body);
  return body;
}

/** GET /apartment/passes/metrics?property_id=&days= → `{source, registrations, traffic}` (days 1..90). */
export const getPassMetrics = (propertyId, days) =>
  get(`/apartment/passes/metrics${query({ property_id: propertyId, days })}`);

// ── /partner/slack/* ─────────────────────────────────────────

/** GET /partner/slack/status → `{connected, team_name, feed_channel_set, revoked}` */
export const getSlackStatus = () => get('/partner/slack/status');

/** POST /partner/slack/install-link */
// `partnerId` is only honoured for a platform admin (View as Partner); a real
// partner session's partner comes from its JWT and the backend ignores the body.
export const slackInstallLink = (partnerId) => post('/partner/slack/install-link', partnerId ? { partner_id: partnerId } : {});

/** GET /partner/slack/identities */
export const listSlackIdentities = () => get('/partner/slack/identities');

/** PATCH /partner/slack/identities/{slack_user_id} `{role}` */
export const updateSlackIdentity = (slackUserId, body) =>
  patch(`/partner/slack/identities/${seg(slackUserId)}`, body);

/** DELETE /partner/slack/identities/{slack_user_id} */
export const deleteSlackIdentity = (slackUserId) => del(`/partner/slack/identities/${seg(slackUserId)}`);

/** POST /partner/slack/feed-channel `{channel_id}` */
export const setSlackFeedChannel = (body) => post('/partner/slack/feed-channel', body);

// ── /partner/team* (spec 2026-10-18-tow-company-team §1.3) ───
//
// The tow company's people. Every member reads the roster; only an Admin
// changes it (the backend answers 404, never 403, otherwise), except a
// member's properties, which Dispatch assigns too (P2). Errors carry
// `email_in_use` / `last_admin` / `unknown_property` as `.code`.

/** GET /partner/team → `{members: [{id, name, email, phone, role, last_login_at, has_password, slack_linked, properties}]}` */
/** `?partner_id=` on a Team call: a platform admin acting for the company it
 *  is viewing as (tow-company team spec §1.3, 2026-10-19). Anyone else leaves
 *  it off and acts in their own company. */
export const teamPath = (path, partnerId) =>
  partnerId ? `${path}?partner_id=${encodeURIComponent(String(partnerId))}` : path;

export const listTeam = ({ partnerId } = {}) => get(teamPath('/partner/team', partnerId));

/** POST /partner/team/invite `{name, email, phone?, role}` — 409 `email_in_use` */
export const inviteTeammate = (body, { partnerId } = {}) => post(teamPath('/partner/team/invite', partnerId), body);

/** PATCH /partner/team/{member_id} `{role?, phone?, name?}` — 409 `last_admin` */
export const patchTeammate = (memberId, body, { partnerId } = {}) => patch(teamPath(`/partner/team/${seg(memberId)}`, partnerId), body);

/** DELETE /partner/team/{member_id} — `removed_at = now()`, 409 `last_admin` */
export const removeTeammate = (memberId, { partnerId } = {}) => del(teamPath(`/partner/team/${seg(memberId)}`, partnerId));

/** POST /partner/team/{member_id}/resend — a new set-password mail */
export const resendTeammate = (memberId, { partnerId } = {}) => post(teamPath(`/partner/team/${seg(memberId)}/resend`, partnerId), {});

/** PUT /partner/team/{member_id}/properties `{property_ids}` (spec §2.2, Admin or
 *  Dispatch) → `{member}`; replaces the set. 422 `unknown_property`, 404 `not_found`. */
export const assignProperties = (memberId, propertyIds, { partnerId } = {}) =>
  put(teamPath(`/partner/team/${seg(memberId)}/properties`, partnerId), { property_ids: [...(propertyIds || [])] });

// ── /requests/action (public, exact paths) ───────────────────

/** GET /requests/action?token= → `{action, request}` preview */
export const getRequestAction = (token) => get(`/requests/action${query({ token })}`);

/** POST /requests/action `{token, action?}` → `{result, request}` */
export const postRequestAction = (body) => post('/requests/action', body);

export const requestsApi = {
  createRequest, listRequests, getRequest, extendRequest, removeRequest,
  reinstateRequest, ackRequest, fulfillRequest, declineRequest, uploadPhoto,
  fetchRequestPhoto, readPlate, lookupPlate, signupContext, signupMatch,
  signup, verifyEmail, resendVerification, changeEmail, listMembers,
  inviteMember, updateMember, removeMember, approveMember, declineMember,
  joinProperty, resendJoinRequest, createApartmentProperty, updateApartmentProperty,
  archiveApartmentProperty, listPartnerProperties, verifyPartnerProperty,
  rejectPartnerProperty, getLotStatus, getPlateTimeline, getPassHistory, getPermits, getPresence, getPropertySummary, getPassMetrics,
  listPauses, listAllPauses, createPause, endPause, cancelPause, getSlackStatus, slackInstallLink, listSlackIdentities, updateSlackIdentity,
  deleteSlackIdentity, setSlackFeedChannel, getRequestAction, postRequestAction,
  listTeam, inviteTeammate, patchTeammate, removeTeammate, resendTeammate, assignProperties,
};

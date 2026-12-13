// ── Enforcement: the Smart Boot fleet on the main dashboard ───────
//
// Gabe, 2026-11-15: "move the enforcement dashboard and scope it for only
// victor and i at the emails of victor@lotlogicparking.com and
// gabriel@lotlogicparking.com, it needs to be on the main dashboard".
//
// Gabe, 2026-11-16: "merge the lotlogic agent into the enforcement tab" and
// "we want them to be able to view the properties that they are scoped into".
// LotLogic's boot agents (partner_members of the "LotLogic" company) sign in
// to the same dashboard and get the tab too, with their own boots and
// properties; /agent now redirects here.
//
// The page talks to the boot-portal edge function with the dashboard session
// token. The function asks the backend who that token is: an admin on its own
// BOOT_ADMIN_EMAILS list sees every boot, a team member sees what the portal's
// own sign-in gives them. The checks below only decide whether the tab shows;
// they are not the security boundary.
// `scripts/enforcement.test.mjs` covers the pure half.

import { getSessionToken } from './api.js';
import { SUPABASE_URL } from './supabase.js';

export const ENFORCEMENT_EMAILS = ['gabriel@lotlogicparking.com', 'victor@lotlogicparking.com'];
export const LOTLOGIC_COMPANY = 'LotLogic';
export const BOOT_PORTAL_URL = `${SUPABASE_URL}/functions/v1/boot-portal`;

/** One of the two LotLogic admins: every boot, the agents and the payments. */
export function isEnforcementAdmin(owner) {
  const email = typeof owner?.email === 'string' ? owner.email.trim().toLowerCase() : '';
  return owner?._role !== 'partner' && ENFORCEMENT_EMAILS.includes(email);
}

/** A LotLogic boot agent: a team member of the "LotLogic" company, signed in as themselves. */
export function isLotLogicAgent(owner) {
  return owner?._role === 'partner' && !!owner.member_id
    && String(owner.company_name || '').trim().toLowerCase() === LOTLOGIC_COMPANY.toLowerCase();
}

/** The tab shows for the two admins and for LotLogic's agents, never while viewing as a partner. */
export function canSeeEnforcement(owner, viewAs = null) {
  if (viewAs) return false;
  return isEnforcementAdmin(owner) || isLotLogicAgent(owner);
}

// What the boot reports (boot-report: 0 locked, 1 and 2 open, 3 stuck).
export function stateLabel(state, model) {
  if (model === 'boot_00') return 'Combination lock';
  if (model === 'keyed') return 'Key lock';
  if (state === 0) return 'Locked';
  if (state === 1 || state === 2) return 'Open';
  if (state === 3) return 'Stuck';
  return 'Unknown';
}

const CMD_LABEL = { 1: 'Unlock', 2: 'Lock', 3: 'Pulse test', 16: 'Clear tamper', 32: 'Test mode', 80: 'Setup Wi-Fi' };
export function commandLabel(cmd) {
  return CMD_LABEL[cmd] || (cmd == null ? '' : `Command ${cmd}`);
}

/** "just now", "4 m ago", "3 h ago", "2 d ago"; "never" without a time. */
export function ago(iso, now = Date.now()) {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return 'never';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** Chips for what needs a person, worst first. */
export function bootFlags(b) {
  const out = [];
  if (b?.fault) out.push({ key: 'fault', label: 'Fault', tone: 'bad' });
  if (b?.tamper) out.push({ key: 'tamper', label: 'Tamper', tone: 'bad' });
  if (b?.lock_refused_battery) out.push({ key: 'refused', label: 'Lock refused: battery', tone: 'bad' });
  if (b?.low_battery) out.push({ key: 'battery', label: 'Low battery', tone: 'warn' });
  if (b && b.online === false && b.model !== 'keyed') out.push({ key: 'offline', label: 'Offline', tone: 'warn' }); // a keyed boot never connects
  return out;
}

export function batteryTone(pct) {
  if (typeof pct !== 'number') return 'muted';
  if (pct < 25) return 'bad';
  if (pct < 50) return 'warn';
  return 'ok';
}

export function money(cents) {
  return typeof cents === 'number' && Number.isFinite(cents) ? `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}` : '—';
}

export function mapUrl(lat, lon) {
  return typeof lat === 'number' && typeof lon === 'number' ? `https://www.google.com/maps?q=${lat},${lon}` : null;
}

// ── Sensor puck audio clips (boot-portal GET /audio, POST /audio-url) ──
// A clip is 30 s: about 10 s before the trigger and 20 s after. Links last 5 minutes and every play or
// download is logged server-side, so the page asks for a link only when someone presses Play or Download.

const TRIGGER_LABEL = { motion: 'Motion', talking: 'Talking', loud: 'Loud', test: 'Test', unknown: 'Clip' };
export function triggerLabel(t) {
  return TRIGGER_LABEL[t] || 'Clip';
}
export function triggerTone(t) {
  return t === 'motion' || t === 'talking' || t === 'loud' ? 'bad' : 'muted';
}

/** Where playback starts: 2 s before the trigger, so the moment itself is heard. */
export function clipStartAt(clip) {
  const t = Number(clip?.trigger_at_s);
  return Number.isFinite(t) ? Math.max(0, t - 2) : 0;
}

/** The trigger's place on the clip's timeline, 0-100 (%), or null. */
export function triggerPct(clip) {
  const t = Number(clip?.trigger_at_s), len = Number(clip?.seconds);
  if (!Number.isFinite(t) || !Number.isFinite(len) || len <= 0) return null;
  return Math.max(0, Math.min(100, (t / len) * 100));
}

/** "about 64 dB" from the loudest block's dBFS (a rough sound level), or ''. */
export function clipLevel(maxDbfs) {
  return typeof maxDbfs === 'number' ? `about ${maxDbfs + 120} dB` : '';
}

/** Midnight in Charlotte (America/New_York) on a yyyy-mm-dd day, as an ISO time; plus `days`. */
export function etDayStart(day, days = 0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '');
  if (!m) return null;
  const utcNoon = Date.UTC(+m[1], +m[2] - 1, +m[3] + days, 12);
  const etHour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' })
    .format(new Date(utcNoon)));
  const offsetH = 12 - etHour;   // 5 in winter, 4 in summer
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + days, offsetH)).toISOString();
}

/** GET /audio's query from the filter form. `to` includes the whole day. */
export function audioQuery({ bootId = '', from = '', to = '', trigger = '' } = {}) {
  const q = { limit: '100' };
  if (bootId) q.boot_id = bootId;
  if (trigger) q.trigger = trigger;
  const since = etDayStart(from), until = etDayStart(to, 1);
  if (since) q.since = since;
  if (until) q.until = until;
  return q;
}

/** Ask for a 5-minute link to a clip (logged as a play or a download). */
export async function clipLink(clipId, action = 'play') {
  const r = await portal('audio-url', { method: 'POST', body: { clip_id: clipId, action } });
  return r.url;
}

const OPEN_DEPLOYMENT = ['locking', 'active', 'release_authorized'];
const DEP_LABEL = {
  locking: 'Locking', active: 'On a car', release_authorized: 'Paid, releasing',
  unlocked: 'Released', cancelled: 'Cancelled',
};
export function deploymentLabel(status) {
  return DEP_LABEL[status] || status || '';
}
export function isOnCar(dep) {
  return !!dep && OPEN_DEPLOYMENT.includes(dep.status);
}

/** Summary tiles over the fleet list. */
export function fleetSummary(boots) {
  const list = Array.isArray(boots) ? boots : [];
  return {
    total: list.length,
    onCar: list.filter(b => OPEN_DEPLOYMENT.includes(b.deployment_status)).length,
    attention: list.filter(b => bootFlags(b).some(f => f.tone === 'bad' || f.key === 'battery')).length,
    online: list.filter(b => b.online).length,
  };
}

/** A property's address on Google Maps, or null without one. */
export function addressMapUrl(address) {
  const a = String(address || '').trim();
  return a ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}` : null;
}

// ── API ──────────────────────────────────────────────────────

export class PortalError extends Error {
  constructor(status, code, message) { super(message || code || `Error ${status}`); this.status = status; this.code = code; }
}

export async function portal(route, { method = 'GET', body, query } = {}) {
  const token = getSessionToken();
  const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
  const res = await fetch(`${BOOT_PORTAL_URL}/${route}${qs}`, {
    method,
    headers: { Authorization: `Bearer ${token || ''}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.ok === false) throw new PortalError(res.status, data?.error, data?.message);
  return data;
}

/** Upload a photo or signature for a boot; returns the stored path the lock/emergency call wants. */
export async function uploadBootFile(bootId, blob, kind) {
  const contentType = blob.type || (kind === 'signature' ? 'image/png' : 'image/jpeg');
  const { upload_url, photo_path } = await portal('photo-url', { method: 'POST', body: { boot_id: bootId, content_type: contentType, kind } });
  const res = await fetch(upload_url, { method: 'PUT', headers: { 'Content-Type': contentType, 'x-upsert': 'false' }, body: blob });
  if (!res.ok) throw new PortalError(res.status, 'upload_failed', 'The photo did not upload. Try again.');
  return photo_path;
}

/** A data: URL (the signature pad) as a Blob. */
export function dataUrlToBlob(url) {
  const [head, b64] = String(url).split(',');
  const type = /data:([^;]+)/.exec(head)?.[1] || 'image/png';
  const bin = atob(b64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

// ── Payments log (GET /boot-portal/payments) ─────────────────

/** "85 m", "1.2 km", "12 km". */
export function meters(m) {
  if (typeof m !== 'number' || !Number.isFinite(m)) return '';
  if (m < 1000) return `${Math.round(m)} m`;
  return m < 10000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 1000)} km`;
}

/** Where a boot was, in words: the property it was at, or how far from the nearest one. */
export function placeLine(p) {
  if (!p?.gps) return 'No GPS recorded';
  const g = p.geo;
  if (g?.at_property) return `${g.property} · ${meters(g.distance_m)} from the address`;
  if (g?.nearest) return `Not at a LotLogic property · nearest ${g.nearest}, ${meters(g.nearest_m)}`;
  return 'GPS recorded, no property to compare';
}

/** Flags a person should look at on one payment row. */
export function paymentFlags(row) {
  const f = [];
  const p = row?.placement;
  if (row?.not_in_square) f.push({ key: 'nosquare', label: 'Marked paid, not found in Square', tone: 'bad' });
  if (row?.cash) f.push({ key: 'cash', label: `Cash${p?.cash_received_by ? ` to ${p.cash_received_by}` : ''}`, tone: 'muted' });
  // Paid the agent in cash, and a card checkout started earlier went through too: refund one.
  if (row?.square && p?.release_reason === 'cash' && row.square.status === 'COMPLETED') {
    f.push({ key: 'twice', label: 'Paid in cash and by card: refund one', tone: 'bad' });
  }
  if (row?.kind === 'other') f.push({ key: 'other', label: 'Not a boot payment', tone: 'muted' });
  if (p && !p.gps) f.push({ key: 'nogps', label: 'No GPS', tone: 'warn' });
  if (p?.gps && p.geo && !p.geo.at_property) f.push({ key: 'off', label: 'Off property', tone: 'warn' });
  if (p?.property_mismatch) f.push({ key: 'mismatch', label: "GPS differs from the driver's property", tone: 'warn' });
  if (row?.square && row.square.fee_cents == null) f.push({ key: 'nofee', label: 'Square fee not reported yet', tone: 'muted' });
  if (row?.square?.refunded_cents > 0) f.push({ key: 'refund', label: 'Refunded', tone: 'warn' });
  return f;
}

/** Square statuses that are money that never arrived; they are listed but never counted. */
export const UNCOLLECTED = new Set(['FAILED', 'CANCELED']);

/** Totals over the payment rows: collected boot payments only, Square's numbers where Square has them. */
export function paymentsSummary(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const boot = list.filter(r => r.kind === 'boot' && !UNCOLLECTED.has(r.square?.status));
  const sum = (xs, f) => xs.reduce((a, r) => a + (Number(f(r)) || 0), 0);
  const placementNet = (p) => (Number(p?.paid_amount_cents) || 0) - (Number(p?.square_fee_cents) || 0) - (Number(p?.refunded_amount_cents) || 0);
  return {
    count: boot.length,
    gross: sum(boot, r => r.square?.amount_cents ?? r.placement?.paid_amount_cents),
    fees: sum(boot, r => r.square?.fee_cents ?? r.placement?.square_fee_cents),
    refunded: sum(boot, r => r.square ? r.square.refunded_cents : r.placement?.refunded_amount_cents),
    net: sum(boot, r => r.square?.net_cents ?? placementNet(r.placement)),
    atProperty: boot.filter(r => r.placement?.geo?.at_property).length,
    offProperty: boot.filter(r => r.placement && !r.placement.geo?.at_property).length,
    other: list.filter(r => r.kind === 'other').length,
  };
}

// ── Agents (GET /boot-portal/agents, POST agent-add|agent-resend|agent-remove) ──
// LotLogic's boot agents: partner_members of the "LotLogic" company who sign in
// to the boot portal. The server (boot-portal agents.ts) checks every rule
// again; these only shape the form and the list.

export const AGENT_ROLES = ['driver', 'dispatcher'];
export const AGENT_ROLE_LABEL = { driver: 'Driver', dispatcher: 'Dispatcher', admin: 'Admin' };
export function agentRoleLabel(role) {
  return AGENT_ROLE_LABEL[role] || role || '';
}

/** The add form as the agent-add body, or the first thing to fix. */
export function agentBody(form) {
  const f = form || {};
  const name = String(f.name || '').trim();
  const email = String(f.email || '').trim().toLowerCase();
  const phone = String(f.phone || '').trim();
  const role = f.role;
  const property_ids = [...new Set((Array.isArray(f.property_ids) ? f.property_ids : []).filter(Boolean))];
  if (name.length < 2) return { error: "Enter the agent's name." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Enter a valid email address.' };
  if (!AGENT_ROLES.includes(role)) return { error: 'Pick driver or dispatcher.' };
  if (role === 'driver' && property_ids.length === 0) return { error: 'Pick at least one property this driver covers.' };
  return { body: { name, email, phone: phone || undefined, role, property_ids } };
}

/** Where the agent's sign-in stands, in words. */
export function agentStatus(a, now = Date.now()) {
  if (!a?.has_password) return { label: 'Invited · no password yet', tone: 'warn' };
  if (!a.last_login_at) return { label: 'Password set · never signed in', tone: 'muted' };
  return { label: `Signed in ${ago(a.last_login_at, now)}`, tone: 'ok' };
}

/** "Every property" for a dispatcher, the names for a driver. */
export function agentCoverage(a) {
  if (a?.role === 'dispatcher' || a?.role === 'admin') return 'Every property';
  const names = (a?.properties || []).map(p => p.name);
  return names.length ? names.join(', ') : 'No properties: cannot boot anywhere';
}

// ── Enforcement: LotLogic's boot placements on the main dashboard ─────
//
// Gabe, 2026-11-15: "move the enforcement dashboard and scope it for only
// victor and i at the emails of victor@lotlogicparking.com and
// gabriel@lotlogicparking.com, it needs to be on the main dashboard".
//
// Gabe, 2026-11-16: "merge the lotlogic agent into the enforcement tab" and
// "we want them to be able to view the properties that they are scoped into".
// LotLogic's boot agents (partner_members of the "LotLogic" company) sign in
// to the same dashboard and get the tab too, with their company's placements and
// their properties; /agent now redirects here.
//
// Owner, 2026-12-14: "we shouldn't need to activate a keyed boot, we should just
// be able to boot. They are not an assignable item; the enforcement officer just
// needs an evidence trail." There is no boot registry: the record is the
// placement (a boot_deployments row), and every boot carries the same pay QR.
//
// The page talks to the boot-portal edge function with the dashboard session
// token. The function asks the backend who that token is: an admin on its own
// BOOT_ADMIN_EMAILS list sees every placement, a team member sees what the portal's
// own sign-in gives them. The checks below only decide whether the tab shows;
// they are not the security boundary.
// `scripts/enforcement.test.mjs` covers the pure half.

import { getSessionToken } from './api.js';
import { SUPABASE_URL } from './supabase.js';

export const ENFORCEMENT_EMAILS = ['gabriel@lotlogicparking.com', 'victor@lotlogicparking.com'];
export const LOTLOGIC_COMPANY = 'LotLogic';
export const BOOT_PORTAL_URL = `${SUPABASE_URL}/functions/v1/boot-portal`;

/** One of the two LotLogic admins: every placement, the agents and the payments. */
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

export function money(cents) {
  return typeof cents === 'number' && Number.isFinite(cents) ? `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}` : '—';
}

export function mapUrl(lat, lon) {
  return typeof lat === 'number' && typeof lon === 'number' ? `https://www.google.com/maps?q=${lat},${lon}` : null;
}

const OPEN_DEPLOYMENT = ['locking', 'active', 'release_authorized'];
const DEP_LABEL = {
  locking: 'On the car', active: 'On the car', release_authorized: 'Released, take it off',
  unlocked: 'Removed', cancelled: 'Cancelled',
};
export function deploymentLabel(status) {
  return DEP_LABEL[status] || status || '';
}
export function isOnCar(dep) {
  return !!dep && OPEN_DEPLOYMENT.includes(dep.status);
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

/**
 * Upload a photo or signature; returns the stored path the lock/cash/emergency call wants. "lock" (the wide photo)
 * and "signature" (the agent's) are for a new placement, so no deployment id; "motorist" and "emergency" belong to one.
 */
export async function uploadPlacementFile(blob, kind, deploymentId = null) {
  const contentType = blob.type || (kind === 'signature' || kind === 'motorist' ? 'image/png' : 'image/jpeg');
  const body = { content_type: contentType, kind, ...(deploymentId ? { deployment_id: deploymentId } : {}) };
  const { upload_url, photo_path } = await portal('photo-url', { method: 'POST', body });
  const res = await fetch(upload_url, { method: 'PUT', headers: { 'Content-Type': contentType, 'x-upsert': 'false' }, body: blob });
  if (!res.ok) throw new PortalError(res.status, 'upload_failed', 'The photo did not upload. Try again.');
  return photo_path;
}

/**
 * A phone photo made small enough to send to the plate reader quickly over 4G: the long side at most `max` px, as a
 * JPEG. The file itself when it is small already or the browser cannot draw it.
 */
export async function shrinkPhoto(file, max = 1600) {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (k === 1 && file.size < 1.5e6) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
    return blob || file;
  } catch {
    return file;
  }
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

/** Where a boot was placed, in words: the property it was at, or how far from the nearest one. */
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
  // Boot off (owner, 2027-01-02): a card the agent ran on the Square app directly and reported; its Square charge is
  // listed on its own (it carries no boot id), and the Card total already counts it.
  if (row?.reported_card) f.push({ key: 'reported', label: 'Card, reported by the agent', tone: 'muted' });
  if (row?.cash) f.push({ key: 'cash', label: `Cash${p?.cash_received_by ? ` to ${p.cash_received_by}` : ''}`, tone: 'muted' });
  // Paid the agent in cash, and a card checkout started earlier went through too: refund one.
  if (row?.square && p?.release_reason === 'cash' && row.square.status === 'COMPLETED') {
    f.push({ key: 'twice', label: 'Paid in cash and by card: refund one', tone: 'bad' });
  }
  if (row?.kind === 'other') f.push({ key: 'other', label: 'Not a boot payment', tone: 'muted' });
  if (p && !p.gps) f.push({ key: 'nogps', label: 'No GPS', tone: 'warn' });
  if (p?.gps && p.geo && !p.geo.at_property) f.push({ key: 'off', label: 'Off property', tone: 'warn' });
  if (p?.property_mismatch) f.push({ key: 'mismatch', label: "GPS differs from the agent's property", tone: 'warn' });
  if (row?.square && row.square.fee_cents == null) f.push({ key: 'nofee', label: 'Square fee not reported yet', tone: 'muted' });
  if (row?.square?.refunded_cents > 0) f.push({ key: 'refund', label: 'Refunded', tone: 'warn' });
  return f;
}

/** Square statuses that are money that never arrived; they are listed but never counted. */
export const UNCOLLECTED = new Set(['FAILED', 'CANCELED']);

/** A row that never brought money in: a declined or canceled card, or a $0 Square entry. Hidden unless asked for. */
export function isNoMoney(row) {
  if (row?.cash) return false;
  if (row?.square) return UNCOLLECTED.has(row.square.status) || !(Number(row.square.amount_cents) > 0);
  return !(Number(row?.placement?.paid_amount_cents) > 0);
}

/**
 * The three numbers the Payments tab leads with: every completed card payment in Square (tied to a boot or not, less
 * refunds), the cash agents took, and the two together. `card` and `cash` count rows; `hidden` the no-money rows.
 */
export function moneySplit(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const card = list.filter(r => r.square && !isNoMoney(r));
  const cash = list.filter(r => r.cash && !isNoMoney(r));
  const cardCents = card.reduce((a, r) => a + (Number(r.square.amount_cents) || 0) - (Number(r.square.refunded_cents) || 0), 0);
  const cashCents = cash.reduce((a, r) => a + (Number(r.placement?.paid_amount_cents) || 0), 0);
  return {
    cardCents, cashCents, totalCents: cardCents + cashCents,
    card: card.length, cash: cash.length, hidden: list.filter(isNoMoney).length,
  };
}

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
  // No property is required: every agent boots at any property that isn't paused (owner, 2026-12-15).
  return { body: { name, email, phone: phone || undefined, role, property_ids } };
}

/** Where the agent's sign-in stands, in words. */
export function agentStatus(a, now = Date.now()) {
  if (!a?.has_password) return { label: 'Invited · no password yet', tone: 'warn' };
  if (!a.last_login_at) return { label: 'Password set · never signed in', tone: 'muted' };
  return { label: `Signed in ${ago(a.last_login_at, now)}`, tone: 'ok' };
}

/** "Every property" for a dispatcher, the names for a driver. */
export function agentCoverage() {
  // Every agent boots at any property that isn't paused (owner, 2026-12-15); assignments no longer limit it.
  return 'Every property not paused';
}

// ── Parking problems: the pure half ───────────────────────────
//
// People at an apartment report a parking problem from the property's QR
// page ("someone is parked in my spot"). The backend stores each report and
// scopes `GET /service-requests` to the caller: the property's office, a
// platform admin, or the enforcement company / LotLogic agents covering it.
// Nobody is dispatched by a report; a person reads it and decides.
//
// The page is `src/pages/ServiceRequestsPage.jsx`; the nav badge in App.jsx
// reads `open_count` through `openCountFrom`.

export const STATUS_FILTERS = Object.freeze([
  Object.freeze({ id: 'open', label: 'Open' }),
  Object.freeze({ id: 'handled', label: 'Handled' }),
]);

/**
 * `{requests, open_count}` from the list route's body, whatever it is. A body
 * that is not the contract's (a 404 page, null from a failed fetch) is an
 * empty inbox, never a crash: the route may not be deployed yet.
 */
export function listFrom(body) {
  const requests = Array.isArray(body?.requests) ? body.requests.filter(r => r && r.id != null) : [];
  return { requests, openCount: openCountFrom(body, requests) };
}

/** The open count the server says, else the open rows in the list, else 0. */
export function openCountFrom(body, requests = null) {
  const n = Number(body?.open_count);
  if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  const list = Array.isArray(requests) ? requests : (Array.isArray(body?.requests) ? body.requests : []);
  return list.filter(r => r && r.status === 'open').length;
}

/**
 * Whether the dashboard shows the Parking problems tab: the server says the
 * login covers a property that takes reports (`enabled`), or there are open
 * ones. A failed read (or a backend without the field) is false.
 */
export function problemsEnabledFrom(body) {
  return !!(body && (body.enabled === true || openCountFrom(body) > 0));
}

/** The list route's path for a filter (and an optional property). */
export function listPath(status = 'open', propertyId = null) {
  const s = ['open', 'handled', 'all'].includes(status) ? status : 'open';
  const q = new URLSearchParams({ status: s });
  if (propertyId) q.set('property_id', String(propertyId));
  return `/service-requests?${q.toString()}`;
}

/** True when the list covers more than one property, so each card names its property. */
export function spansProperties(requests) {
  const ids = new Set((Array.isArray(requests) ? requests : []).map(r => r?.property_id).filter(Boolean));
  return ids.size > 1;
}

/** Newest first, by `created_at`. */
export function newestFirst(requests) {
  return [...(Array.isArray(requests) ? requests : [])]
    .sort((a, b) => (Date.parse(b?.created_at) || 0) - (Date.parse(a?.created_at) || 0));
}

/**
 * Puts one changed report (the handle / reopen answer) into the list shown
 * under `filter`: replaced in place when it still belongs there, dropped when
 * it moved to the other filter.
 */
export function applyChange(requests, changed, filter) {
  const list = Array.isArray(requests) ? requests : [];
  if (!changed || changed.id == null) return list;
  const belongs = filter === 'all' || changed.status === filter;
  const out = list.filter(r => r.id !== changed.id);
  if (!belongs) return out;
  const i = list.findIndex(r => r.id === changed.id);
  if (i < 0) return newestFirst([...out, changed]);
  const copy = [...list];
  copy[i] = changed;
  return copy;
}

/** "tel:+17045550123" from what was typed; null when there is no digit to call. */
export function telHref(phone) {
  const raw = String(phone || '').trim();
  if (!/\d/.test(raw)) return null;
  const cleaned = raw.replace(/[^\d+]/g, '');
  return cleaned ? `tel:${cleaned}` : null;
}

/** "mailto:a@b.co", or null when it does not look like an address. */
export function mailtoHref(email) {
  const e = String(email || '').trim();
  return /^[^\s@]+@[^\s@]+$/.test(e) ? `mailto:${encodeURIComponent(e).replace(/%40/g, '@')}` : null;
}

/** "just now", "12 min ago", "3 h ago", "2 days ago"; '' without a time. */
export function ageLabel(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const mins = Math.max(0, Math.floor((now - t) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  const days = Math.floor(hrs / 24);
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

/** "Tue Dec 8, 6:12 PM" in Charlotte time (every property is in Eastern time today). */
export function whenLabel(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleString('en-US', {
    timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

/** "Handled by Dana · Tue Dec 8, 6:40 PM" (parts left out when unknown). */
export function handledLine(request) {
  if (request?.status !== 'handled') return '';
  const who = String(request?.handled_by || '').trim();
  const when = whenLabel(request?.handled_at);
  return ['Handled', who ? `by ${who}` : ''].filter(Boolean).join(' ') + (when ? ` · ${when}` : '');
}

/** "Unit 204 · Dana Ortiz" — the header line under the property. */
export function whoLine(request) {
  const unit = String(request?.unit || '').trim();
  const name = String(request?.name || '').trim();
  return [unit ? (/^unit\b/i.test(unit) ? unit : `Unit ${unit}`) : '', name].filter(Boolean).join(' · ');
}

/** The empty-state sentence for a filter. */
export function emptyLine(filter) {
  return filter === 'handled'
    ? 'No handled reports yet.'
    : 'No open parking problems. New reports from the property’s QR page show up here.';
}

/**
 * The scoped photo proxy for a report's car photo (`GET /service-requests/{id}/photo`),
 * or null when the report has none (one sent before photos were required).
 */
export function photoPath(request) {
  if (!request || !request.id || request.has_photo !== true) return null;
  return `/service-requests/${encodeURIComponent(request.id)}/photo`;
}

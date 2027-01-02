// The boot agent's rules, used by the dashboard's Enforcement tab
// (pages/EnforcementPage.jsx: the placement page and "Boot a car"), with
// no DOM and no network, so `scripts/agentLogic.test.mjs` can cover them. They
// came from Victor's /agent screen, which now redirects to /app. LotLogic fields
// keyed boots only: ordinary numbered boots opened with their key, with no
// electronics, and not registered: the record is the placement, not the boot
// (docs/keyed-boots.md). Every rule here mirrors what the boot-portal
// edge function enforces (supabase/functions/boot-portal), used to decide what
// to show. The server checks every one again and its message wins.
//
// Design: the "LotLogic Enforcement Agent (mockup)" artifact. Sentence case,
// 12-hour times.

import { fmtPauseTime } from '../lib/pause.js';

export const OPEN_DEPLOYMENT = ['locking', 'active', 'release_authorized'];
export const EMERGENCY_MIN_CHARS = 20;                      // boot-portal EMERGENCY_MIN_CHARS
/** The motorist's pay page (boot-release). No sticker goes on boots any more (owner, 2026-12-24): the agent shows the pay QR. */
export const PAY_PAGE = 'https://boot-release.vercel.app';
/** The pay page opened at one placement (boot-release ?d=): the QR the agent shows the motorist, no plate to type. */
export const payPageFor = (id) => `${PAY_PAGE}/?d=${encodeURIComponent(id)}`;

// ── formatting ─────────────────────────────────────────────────────────────
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** "3:05 PM". */
export function timeOf(iso) {
  const t = iso ? new Date(iso) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
}

/** "3:05 PM" today, else "Tue 3:05 PM". */
export function dayTime(iso, now = Date.now()) {
  const t = iso ? new Date(iso) : null;
  if (!t || Number.isNaN(t.getTime())) return '';
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0);
  return t.getTime() >= d0.getTime() ? timeOf(iso) : `${t.toLocaleDateString('en-US', { weekday: 'short' })} ${timeOf(iso)}`;
}

/** "just now", "4 min ago", "3 h ago", "2 d ago", "never". */
export function ago(iso, now = Date.now()) {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return 'never';
  const m = Math.round(Math.max(0, now - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
}

export function money(cents) {
  return typeof cents === 'number' && Number.isFinite(cents) ? `$${(cents / 100).toFixed(2)}` : '';
}

/** What boot-portal stores as the plate: upper case, letters and digits, 12 at most. */
export function normPlate(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

// ── a placement's state ────────────────────────────────────────────────────
// Keyed boots are not registered (owner, 2026-12-14): the record is the placement (a boot_deployments row), keyed
// by its id. GET /placements lists the open ones and those closed in the last 24 hours.
export const onCar = (status) => OPEN_DEPLOYMENT.includes(status);

/** The status pill for a placement: on the car, released (take it off), or removed. */
export function placementStatus(p) {
  if (p?.status === 'release_authorized') return { tone: 'done', text: 'Released, take it off' };
  if (onCar(p?.status)) return { tone: 'on', text: 'On the car' };
  if (p?.status === 'cancelled') return { tone: 'grey', text: 'Cancelled' };
  return { tone: 'grey', text: 'Removed' };
}

/** "boot No. 7" when the agent typed the number painted on the boot, else "". */
export function bootNo(n) {
  const t = String(n ?? '').trim();
  return t ? `boot No. ${t}` : '';
}

/** On cars (every open placement) and to take off (released, still on the car), for the counters over the list. */
export function placementCounts(placements) {
  const list = Array.isArray(placements) ? placements : [];
  return {
    onCars: list.filter((p) => onCar(p.status)).length,
    toRemove: list.filter((p) => p.status === 'release_authorized').length,
  };
}

const ms = (iso) => { const t = iso ? new Date(iso).getTime() : NaN; return Number.isFinite(t) ? t : 0; };
const listOrder = (p) => (p.status === 'release_authorized' ? 0 : onCar(p.status) ? 1 : 2);
/** Released (take it off) first, then on a car, then the ones taken off today; newest first inside each. */
export function sortPlacements(placements) {
  return (Array.isArray(placements) ? placements : []).slice()
    .sort((a, b) => listOrder(a) - listOrder(b) || ms(b.applied_at) - ms(a.applied_at));
}

/** The placement, only while the boot is still on the car. */
export function openPlacement(p) {
  return p && onCar(p.status) ? p : null;
}

/** The release notice's title: what released it, and when for a payment. */
export function releaseTitle(d) {
  if (d.release_reason === 'cash') return `Paid ${money(d.paid_amount_cents)} cash at ${timeOf(d.paid_at)}${d.cash_received_by ? ` to ${d.cash_received_by}` : ''}`;
  if (d.release_reason === 'waived') return 'Fee waived';
  if (d.release_reason === 'emergency') return 'Emergency release';
  return d.paid_at ? `Paid ${money(d.paid_amount_cents ?? d.fee_cents)} at ${timeOf(d.paid_at)}` : 'Released';
}

/** The notices at the top of a placement (GET /placement's `placement`): {tone, title, text}. */
/** The notice for a tow already dispatched: {at, by, company}. */
export function towNotice(t) {
  if (t.via === 'call') {
    return {
      tone: 'ready', title: t.confirmed_at ? `Tow confirmed at ${timeOf(t.confirmed_at)}` : `Tow called in${t.at ? ` at ${timeOf(t.at)}` : ''}`,
      text: `Called in to ${t.company || 'the tow company'}${t.by ? ` by ${t.by}` : ''}${t.at && t.confirmed_at ? ` at ${timeOf(t.at)}` : ''}. ` +
        (t.confirmed_at ? `${t.company || 'The tow company'} confirmed. ` : '') +
        (t.eta?.minutes ? `Truck ETA about ${t.eta.minutes} min (around ${timeOf(t.eta.arrive_at)}). ` : '') +
        'Mark it removed once the boot is off.',
    };
  }
  return {
    tone: 'ready', title: t.confirmed_at ? `Tow confirmed at ${timeOf(t.confirmed_at)}` : `Tow dispatched${t.at ? ` at ${timeOf(t.at)}` : ''}`,
    text: `Texted to ${t.company || 'the tow company'}${t.by ? ` by ${t.by}` : ''}${t.at && t.confirmed_at ? ` at ${timeOf(t.at)}` : ''}. ` +
      (t.confirmed_at ? `${t.company || 'The tow company'} texted back to confirm. ` : 'Waiting for them to text back to confirm. ') +
      (t.eta?.minutes ? `Truck ETA about ${t.eta.minutes} min (around ${timeOf(t.eta.arrive_at)}). ` : t.confirmed_at ? 'ETA not sent yet. ' : '') +
      'Mark it removed once the boot is off.',
  };
}

export function placementNotices(p) {
  const d = openPlacement(p);
  if (d?.status === 'release_authorized') {
    return [{ tone: 'done', title: releaseTitle(d), text: `Take the boot off with its key${d.property ? ` at ${d.property}` : ''}, then mark it removed.` }];
  }
  if (d) {
    const n = [{
      tone: 'on', title: 'Waiting for payment',
      text: `${money(d.fee_cents)} fee. The motorist pays on their phone by scanning your pay QR (Show pay QR), or pays you by card on the Square app or in cash; then tap Boot off.`,
    }];
    if (d.tow) n.unshift(towNotice(d.tow));
    return n;
  }
  return [];
}

/**
 * The buttons on a placement, in order. Each is {act, label, kind}: qr, card, cash, waive, emergency, removed.
 * None once the boot is off the car.
 */
export function placementActions(p) {
  const d = openPlacement(p);
  if (!d) return [];
  if (d.status === 'release_authorized') return [{ act: 'removed', label: 'Mark removed', kind: 'primary' }];
  return [
    // Boot off (owner, 2027-01-02): card or cash and the amount, reported after; no motorist signature.
    { act: 'bootoff', label: 'Boot off', kind: 'primary' },
    { act: 'qr', label: 'Show pay QR', kind: 'primary' },
    // Dispatch tow (owner, 2026-12-24): any agent; gone once a tow is dispatched for this boot.
    ...(d.tow ? [] : [{ act: 'tow', label: 'Dispatch tow', kind: 'primary' }]),
    { act: 'waive', label: 'Release without payment', kind: 'secondary' },
    { act: 'emergency', label: 'Emergency release', kind: 'danger-ghost' },
  ];
}

// ── boot a car: one page, then sign ────────────────────────────────────────
// Owner, 2026-12-18: property, place the boot, two photos on the same page (the plate; then the boot on the car with
// the sticker on the window), submit, then sign as the confirmation. The plate, state and car are read from the plate
// photo (boot-portal read-plate): the agent checks them and types only what could not be read.
/** boot_deployments.boot_number: 1 to 20 characters (migration 20261214160000). */
export const BOOT_NUMBER_MAX = 20;

/** The first photo (POST /photo-url kind "plate"), read for the plate and the car. */
export const PLATE_PHOTO = {
  label: 'Photo of the plate',
  hint: 'Close up, the whole plate in the frame',
  missing: 'photo of the plate',
};
/** The placement photo (kind "lock"): the whole car with the boot on the wheel and the sticker on the window. */
export const PLACEMENT_PHOTO = {
  label: 'Boot on the car, sticker on the window',
  hint: 'Step back: the whole car, the boot on the wheel and the sticker on the window',
  missing: 'photo of the boot on the car',
};

export function newPlacement() {
  return {
    stage: 'form', property_id: '', plate: '', plate_state: 'NC', make: '', model: '', color: '', spot: '', notes: '',
    boot_number: '', plate_photo_path: '', plate_photo_preview: '', plate_read: '', photo_path: '', photo_preview: '',
    signed_name: '', signature: null, signed_at: null, resign: false,
  };
}

/** The number painted on the boot as boot-portal stores it: trimmed, inner spaces collapsed, 20 characters at most. */
export function cleanBootNumber(v) {
  return String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, BOOT_NUMBER_MAX);
}

/** The fields a signature vouches for. Changing any of them after signing clears the signature. */
export const SIGNED_FIELDS = ['property_id', 'plate', 'plate_state', 'make', 'model', 'color', 'spot', 'notes', 'boot_number',
  'plate_photo_path', 'photo_path', 'signed_name'];

/** The placement with one field changed. A changed signed field clears the signature, and the page asks again. */
export function editPlacement(f, key, value) {
  const next = { ...f, [key]: value };
  if (f.signature && SIGNED_FIELDS.includes(key) && value !== f[key]) Object.assign(next, { signature: null, signed_at: null, resign: true });
  return next;
}

export function signPlacement(f, pngDataUrl, at = new Date().toISOString()) {
  return pngDataUrl ? { ...f, signature: pngDataUrl, signed_at: at, resign: false } : { ...f, signature: null, signed_at: null };
}

/**
 * The plate photo's read (boot-portal read-plate `read`) put into the form: the plate, its state and the car. What
 * could not be read keeps what is there. `plate_read` keeps the reader's plate, so the record shows a correction.
 */
export function applyPlateRead(f, read) {
  const r = read || {};
  const plate = normPlate(r.plate);
  let next = { ...f, plate_read: plate };
  for (const [k, v] of [['plate', plate], ['plate_state', String(r.state || '').toUpperCase()], ['make', r.make], ['model', r.model], ['color', r.color]]) {
    if (v) next = editPlacement(next, k, v);
  }
  return next;
}

/** "White Toyota Camry", or "" when nothing is known about the car. */
export function vehicleLine(f) {
  return [f?.color, f?.make, f?.model].map((x) => String(x || '').trim()).filter(Boolean).join(' ');
}

/**
 * What still stops Submit, in words for "Still needed: …". ctx: {properties}. The boot number is optional: keyed boots
 * are not registered. The plate is asked for only once its photo is in (it is read from it).
 */
export function placementMissing(f, ctx = {}) {
  const m = [];
  // A paused property does not stop the page. boot-portal lock() decides: it accepts a boot of a car LotLogic texted
  // the drivers to boot before the pause started (spec Part 3; pause_gate.ts dispatchedBeforePause), which this
  // screen cannot see, and refuses any other. bootPauseNotice warns first.
  if (!(ctx.properties || []).length) m.push('a property assigned to you (ask LotLogic)');
  else if (!f.property_id) m.push('property');
  if (!f.plate_photo_path) m.push(PLATE_PHOTO.missing);
  else if (normPlate(f.plate).length < 2) m.push('plate');
  if (!/^[A-Z]{2}$/.test(String(f.plate_state || '').trim().toUpperCase())) m.push('plate state');
  if (!f.photo_path) m.push(PLACEMENT_PHOTO.missing);
  return m;
}

/** What still stops Sign and place. */
export function signMissing(f) {
  const m = [];
  if (String(f.signed_name || '').trim().length < 2) m.push('your full name');
  if (!f.signature) m.push('signature');
  return m;
}

/**
 * The enforcement pause at the property picked, said before the
 * photos and the signature (spec 2026-11-16 Part 3). boot-portal GET
 * /properties gives each property `paused_until` (the running pause's end,
 * ISO, or null), or, when it could not read the pauses, no field and a
 * top-level `pauses_unknown: true`. The server refuses a lock at a paused
 * property unless LotLogic texted the drivers to boot that car before the
 * pause started; this says so first, and does not stop the agent. The end is the server's, as
 * it was when the list was read, never this device's clock.
 * @returns {null | {kind: 'paused' | 'unknown', text: string}}
 */
export function bootPauseNotice(property, pausesUnknown = false, now = Date.now()) {
  if (!property) return null;
  if (property.paused_until) {
    const until = fmtPauseTime(property.paused_until, now);
    return { kind: 'paused', text: `Enforcement is paused here${until ? ` until ${until}` : ''} — do not boot unless LotLogic texted you this car before the pause started` };
  }
  if (pausesUnknown) return { kind: 'unknown', text: 'Could not check for a pause' };
  return null;
}

/**
 * The attestation boot-portal writes when the boot is placed (its attestation()),
 * shown before signing: "boot No. 7" when the agent typed the number, else "a boot".
 * The server stamps its own time; this shows the time of signing.
 */
export function attestation(name, bootNumber, plate, state, at = new Date()) {
  const when = new Date(at).toLocaleString('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
  });
  const st = String(state || '').trim().toUpperCase();
  const boot = bootNo(cleanBootNumber(bootNumber)) || 'a boot';
  return `I, ${name || '[your name]'}, placed ${boot} on the vehicle with plate ${normPlate(plate) || '[plate]'}${st ? ` (${st})` : ''} on ${when}. ` +
    'The plate, photo and location I submitted are accurate.';
}

// ── cash paid to the agent (POST /cash) ────────────────────────────────────
/** Mirrors supabase/functions/_shared/release.ts RELEASE_VERSION: the version the motorist signs is stored inside the text. */
export const RELEASE_VERSION = 'draft-2026-12-14.2';

/**
 * The release the motorist signs on the agent's phone before the boot comes off: _shared/release.ts
 * cashReleaseText, word for word. The server writes its own copy with its own clock; this shows it first.
 */
export function cashReleaseText({ name, amountCents, plate, bootNumber, agent, at = new Date() }) {
  const when = new Date(at).toLocaleString('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  const paid = `$${((Number(amountCents) || 0) / 100).toFixed(2)}`;
  return `I, ${name || '[motorist name]'}, paid ${paid} in cash to ${agent || '[agent]'} of LotLogic on ${when} to have ${bootNo(cleanBootNumber(bootNumber)) || 'the boot'} ` +
    `removed from the vehicle with plate ${plate || '[plate]'}. I confirm the boot was removed in my presence and that I have ` +
    'inspected the vehicle and its wheel. I release LotLogic, its agents and the property from any claim of damage arising ' +
    `from the boot or its removal. (Release ${RELEASE_VERSION})`;
}

/** "250", "$250.00", "250.5" -> cents, or null. */
export function dollarsToCents(s) {
  const t = String(s ?? '').replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

/** What still stops the cash sheet being sent, in words, as boot-portal cash.ts checks it again. */
export function cashMissing(c, feeCents) {
  const m = [];
  const cents = dollarsToCents(c?.amount);
  if (cents == null || cents <= 0) m.push('the cash you took');
  if (String(c?.name || '').trim().length < 2) m.push("the motorist's printed name");
  if (!c?.signature) m.push("the motorist's signature");
  return m;
}

// ── marking a boot removed: the removal note (owner, 2026-12-24) ─────────────
// The agent must say when the boot came off, how much was collected and whether a tow was dispatched; the note is
// optional. boot-portal POST /removed checks the same (boot-portal/removal.ts).

/** "HH:MM" on this phone's clock -> ISO. Today, or yesterday when today's would be in the future (a boot taken off
 * before midnight, noted after). */
export function removalTimeIso(hhmm, now = new Date()) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  const d = new Date(now); d.setHours(+m[1], +m[2], 0, 0);
  if (d.getTime() > now.getTime() + 5 * 60 * 1000) d.setDate(d.getDate() - 1);
  return d.toISOString();
}
/** The current time as "HH:MM", for the time box. */
export const hhmmNow = (now = new Date()) => `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

/** What is still missing from the removal note: {time, collected (dollars text), tow ('yes'|'no'|''), note}. */
export function removalMissing(f) {
  const m = [];
  if (!removalTimeIso(f?.time)) m.push('the time the boot came off');
  const c = dollarsToCents(f?.collected);
  if (c == null || c < 0) m.push('how much was collected ($0 if nothing)');
  if (f?.towDispatched) { if (f?.towed !== 'yes' && f?.towed !== 'no') m.push('whether the car was towed'); }
  else if (f?.tow !== 'yes' && f?.tow !== 'no') m.push('whether a tow was dispatched');
  return m;
}

/** What still stops Boot off, in words: how they paid, an amount above $0, then the removal note. */
export function bootOffMissing(f) {
  const m = [];
  if (f?.method !== 'card' && f?.method !== 'cash') m.push('how they paid (card or cash)');
  const c = dollarsToCents(f?.collected);
  if (c == null || c <= 0) m.push('how much they paid');
  return [...m, ...removalMissing({ ...f, collected: c == null || c <= 0 ? '0' : f.collected })];
}

/** The POST /boot-off body. */
export function bootOffBody(f, now = new Date()) {
  return { ...removalBody(f, now), method: f.method };
}

/** The POST /removed body for a complete note. */
export function removalBody(f, now = new Date()) {
  const base = { removed_at: removalTimeIso(f.time, now), collected_cents: dollarsToCents(f.collected), note: String(f.note || '').trim() };
  // A tow already dispatched: "was the car towed?" (No texts the tow company a cancellation).
  return f.towDispatched ? { ...base, towed: f.towed === 'yes' } : { ...base, tow_dispatched: f.tow === 'yes' };
}

// ── charge the card on Square (Tap to Pay) ─────────────────────────────────
// The agent's phone opens LotLogic's Square Point of Sale app with the amount (Square's Point of Sale API, mobile web);
// the motorist taps their card on the phone; Square sends the phone back to SQUARE_CALLBACK with its transaction id,
// and boot-portal POST /card looks the payment up in Square and releases the boot. Any amount (owner, 2026-12-24).

/** Mirrors supabase/functions/_shared/release.ts AGENT_CARD_RELEASE_VERSION. */
export const AGENT_CARD_RELEASE_VERSION = 'draft-2026-12-24.1';
/** LotLogic Pay2Park, the Square app whose access token boot-portal holds (public: Square calls it the client id). */
export const SQUARE_APP_ID = 'sq0idp-aP-8Ccvr6NX7gw0_uWzMrw';
/** Registered as the Web Callback URL on that app's Point of Sale API page; vercel.json sends /app/* to the dashboard. */
export const SQUARE_CALLBACK = 'https://lotlogicparking.com/app/square-return';
/** localStorage: the charge sent to Square, waiting for Square to send the phone back. */
export const SQUARE_PENDING_KEY = 'lotlogic_square_pending';
/** localStorage: what Square sent back (the callback's query string), read by the Enforcement tab. */
export const SQUARE_RETURN_KEY = 'lotlogic_square_return';
/** A charge older than this is forgotten: Square never came back for it, and the payment list covers it. */
export const SQUARE_PENDING_MAX_MS = 30 * 60 * 1000;

/** The release the motorist signs before the agent charges the card: _shared/release.ts agentCardReleaseText, word for word. */
export function agentCardReleaseText({ name, amountCents, plate, bootNumber, agent, at = new Date() }) {
  const when = new Date(at).toLocaleString('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  const paid = `$${((Number(amountCents) || 0) / 100).toFixed(2)}`;
  return `I, ${name || '[motorist name]'}, paid ${paid} by card to ${agent || '[agent]'} of LotLogic on ${when} to have ${bootNo(cleanBootNumber(bootNumber)) || 'the boot'} ` +
    `removed from the vehicle with plate ${plate || '[plate]'}. I confirm the boot was removed in my presence and that I have ` +
    'inspected the vehicle and its wheel. I release LotLogic, its agents and the property from any claim of damage arising ' +
    `from the boot or its removal. (Release ${AGENT_CARD_RELEASE_VERSION})`;
}

/** What still stops the card sheet, in words. Any amount above zero: it need not be the fee. */
export function cardMissing(c) {
  const m = [];
  const cents = dollarsToCents(c?.amount);
  if (cents == null || cents <= 0) m.push('the amount to charge');
  if (String(c?.name || '').trim().length < 2) m.push("the motorist's printed name");
  if (!c?.signature) m.push("the motorist's signature");
  return m;
}

/**
 * The link that opens Square Point of Sale to charge `amountCents` by card. Android: an intent; iPhone: Square's
 * square-commerce-v1 scheme. `note` shows in Square (the plate, and "boot_deployment:<id>", which the payments log
 * also joins on); `state` comes back in the callback.
 */
export function squareChargeUrl({ amountCents, note, state, android }) {
  const amount = Math.round(Number(amountCents));
  if (android) {
    const extra = (k, v) => `S.com.squareup.pos.${k}=${encodeURIComponent(v)}`;
    return ['intent:#Intent', 'action=com.squareup.pos.action.CHARGE', 'package=com.squareup',
      extra('WEB_CALLBACK_URI', SQUARE_CALLBACK), extra('CLIENT_ID', SQUARE_APP_ID), extra('API_VERSION', 'v2.0'),
      `i.com.squareup.pos.TOTAL_AMOUNT=${amount}`, extra('CURRENCY_CODE', 'USD'), extra('TENDER_TYPES', 'com.squareup.pos.TENDER_CARD'),
      extra('NOTE', note || ''), extra('REQUEST_METADATA', state || ''), 'l.com.squareup.pos.AUTO_RETURN_TIMEOUT_MS=3200', 'end'].join(';');
  }
  const data = {
    amount_money: { amount, currency_code: 'USD' }, callback_url: SQUARE_CALLBACK, client_id: SQUARE_APP_ID, version: '1.3',
    notes: note || '', state: state || '', options: { supported_tender_types: ['CREDIT_CARD'], auto_return: true },
  };
  return `square-commerce-v1://payment/create?data=${encodeURIComponent(JSON.stringify(data))}`;
}

const SQUARE_ERRORS = {
  payment_canceled: 'The charge was canceled in Square. Nothing was charged.',
  TRANSACTION_CANCELED: 'The charge was canceled in Square. Nothing was charged.',
  not_logged_in: 'Square isn\'t signed in on this phone. Sign in to LotLogic\'s Square, then charge again.',
  user_not_active: 'Square isn\'t signed in on this phone. Sign in to LotLogic\'s Square, then charge again.',
  unsupported_tender_type: 'Square couldn\'t take a card on this phone. Check Tap to Pay is set up in Square.',
};

/**
 * What Square sent back to SQUARE_CALLBACK (a query string), on either phone:
 * {ok: true, transactionId, clientTransactionId, state} or {ok: false, error, message, state}.
 * transactionId is null when Square took the payment offline: the agent then picks it from the payment list.
 */
export function readSquareReturn(search) {
  const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  let r;
  if (q.has('data')) {
    let d = {};
    try { d = JSON.parse(q.get('data')) || {}; } catch { d = {}; }
    r = { status: d.status, transactionId: d.transaction_id, clientTransactionId: d.client_transaction_id, state: d.state, error: d.error_code };
  } else {
    const k = (n) => q.get(`com.squareup.pos.${n}`);
    r = { transactionId: k('SERVER_TRANSACTION_ID'), clientTransactionId: k('CLIENT_TRANSACTION_ID'), state: k('REQUEST_METADATA'), error: k('ERROR_CODE') };
    r.status = r.error ? 'error' : (r.transactionId || r.clientTransactionId) ? 'ok' : 'error';
  }
  const state = r.state || null;
  if (r.status === 'ok' && !r.error) {
    return { ok: true, transactionId: r.transactionId || null, clientTransactionId: r.clientTransactionId || null, state };
  }
  const error = r.error || 'no_result';
  return { ok: false, error, message: SQUARE_ERRORS[error] || `Square didn't finish the charge (${error}). Check Square before charging again.`, state };
}

/** The notes boot-portal stores: where on the property, then anything else. */
export function placementNotes(f) {
  return [String(f.spot || '').trim() && `Location: ${String(f.spot).trim()}`, String(f.notes || '').trim()].filter(Boolean).join('\n') || undefined;
}

/** The POST /lock body. */
export function lockBody(f, signaturePath, pos = {}) {
  const t = (v, n) => (String(v || '').trim() ? String(v).trim().slice(0, n) : undefined);
  return {
    plate_text: normPlate(f.plate),
    plate_state: String(f.plate_state || '').trim().toUpperCase().slice(0, 4) || undefined,
    property_id: f.property_id || undefined,
    boot_number: cleanBootNumber(f.boot_number) || undefined,
    plate_photo_path: f.plate_photo_path || undefined,
    plate_read: f.plate_read || undefined,
    photo_path: f.photo_path,
    signature_path: signaturePath,
    signed_name: String(f.signed_name || '').trim(),
    vehicle_make: t(f.make, 40), vehicle_model: t(f.model, 40), vehicle_color: t(f.color, 30),
    notes: placementNotes(f),
    lat: pos.lat ?? undefined, lon: pos.lon ?? undefined, accuracy_m: pos.accuracy_m ?? undefined,
  };
}

/** The emergency sheet can be sent: a reason and at least 20 characters of explanation. */
export function emergencyReady(e) {
  return !!e?.reason && String(e?.explanation || '').trim().length >= EMERGENCY_MIN_CHARS;
}

// ── Check a plate (boot-portal plate-check) ─────────────────────
// Owner, 2027-01-02: drivers at apartments see at once who is a resident and who is a visitor, and "most importantly
// are they in violation or no and what is it". "Resident" / "Visitor" are the owner's words for this screen.
const clockOf = (iso) => {
  const d = new Date(iso || '');
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' });
};

/** The answer a driver reads first: {violation, title, reason}, from a plate-check response. */
export function plateVerdictView(r) {
  if (!r?.verdict) return null;
  const v = r.verdict;
  const res = (r.residents || []).find(x => x.id === v.resident_id);
  const vis = (r.visitors || []).find(x => x.id === v.visitor_id);
  const prop = r.property?.name || 'this property';
  const unit = (u) => (u ? `Unit ${u}` : 'no unit given');
  const map = {
    resident: ['Resident', `${unit(res?.unit)}. Approved parking pass.`],
    resident_pending: ['Resident', `${unit(res?.unit)}. Registered, waiting for the office to approve. Don't boot.`],
    visitor: ['Visitor', `Parking pass${vis?.host_unit ? ` from Unit ${vis.host_unit}` : ''} until ${clockOf(vis?.valid_until)}.`],
    do_not_tow: ['Do not tow', `On ${prop}'s do-not-tow list.`],
    hold: ['On hold', 'The office put this car on hold. Don\'t boot.'],
    tow_requested: ['Violation', 'The office asked for this car to be towed.'],
    visitor_ended: ['Violation', `Visitor parking pass ended ${clockOf(vis?.ended_at)}${vis?.host_unit ? ` (Unit ${vis.host_unit})` : ''}.`],
    resident_rejected: ['Violation', `Resident registration was not approved${res?.reject_reason ? `: ${res.reject_reason}` : ''}.`],
    no_pass: ['Violation', `No parking pass at ${prop}.`],
  };
  const [title, reason] = map[v.code] || ['Violation', `No parking pass at ${prop}.`];
  return { violation: !!v.violation, title, reason };
}

/** The lines under the verdict: what else the driver should know before booting. */
export function plateCheckNotes(r) {
  const out = [];
  if (r?.paused) out.push(`Enforcement is paused here until ${clockOf(r.paused.ends_at)}. Don't boot.`);
  if (r?.open_boot) out.push(`Already booted${r.open_boot.boot_number ? ` (boot No. ${r.open_boot.boot_number})` : ''}${r.open_boot.property ? ` at ${r.open_boot.property}` : ''}.`);
  for (const e of r?.elsewhere || []) {
    out.push(e.kind === 'resident'
      ? `Also a resident at ${e.property}${e.unit ? ` (Unit ${e.unit})` : ''}. That doesn't cover ${r.property?.name || 'this property'}.`
      : `Has a visitor parking pass at ${e.property} until ${clockOf(e.valid_until)}. That doesn't cover ${r.property?.name || 'this property'}.`);
  }
  return out;
}

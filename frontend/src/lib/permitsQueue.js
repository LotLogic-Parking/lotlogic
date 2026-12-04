// ── The manager's approval queue, pure half (task F4) ────────
//
// Everything the Passes tab decides without a DOM: which segment a row is in,
// how requests group by unit against the property's vehicle cap, which pending
// row would put a unit over that cap, the age chip against the 72-hour review
// window, the sentence a denial sends, what each document should prove, the
// car on a request (task F5b) and what the search matches, and the
// `?status=&q=` round trip. `scripts/permitsQueue.test.mjs` covers it.
//
// Rows come from `GET /apartment/passes/permits` (`{residents, guests}`) and
// keep every server column; `queueRows` only adds `kind` (the API path word,
// `resident` | `guest`, never shown) and a stable `key`.
//
// Two rules the whole file keeps:
//   * Copy says "parking pass" — long-term or short-term — and never names the
//     two tables' people (CLAUDE.md naming rule; portalNaming.test.mjs scans
//     this file's strings).
//   * The cap is advisory here. The backend refuses the (cap+1)th registration
//     (409 unit_vehicle_limit, task B1) but approve has no server check, so the
//     queue is the only place an over-limit approval is caught.

import { fmtET } from './holdTime.js';

/** Hours a long-term request is protected from tow while it waits (B2's `PENDING_PROTECTION_HOURS`). */
export const REVIEW_WINDOW_HOURS = 72;

const MINUTE = 60000;
const HOUR = 60 * MINUTE;

// ── Rows and segments ─────────────────────────────────────────

/** Flatten the permits payload into one list of rows with `kind` and `key`. */
export function queueRows(payload) {
  const longTerm = Array.isArray(payload?.residents) ? payload.residents : [];
  const shortTerm = Array.isArray(payload?.guests) ? payload.guests : [];
  return [
    ...longTerm.map(r => ({ ...r, kind: 'resident', key: `resident:${r.id}` })),
    ...shortTerm.map(r => ({ ...r, kind: 'guest', key: `guest:${r.id}` })),
  ];
}

export function isLongTerm(row) {
  return row?.kind === 'resident';
}

// Status → segment. A long-term pass is `approved`, a short-term one `active`;
// both read "Approved". Void, expired, cancelled, revoked and towed rows are
// not decisions waiting on anyone: they are History, with a short-term pass
// that is still `active` on the server but past its `valid_until`.
const SEGMENT_BY_STATUS = {
  resident: { pending: 'pending', approved: 'approved', rejected: 'denied' },
  guest: { pending: 'pending', active: 'approved', rejected: 'denied' },
};

// The statuses that left service. `resident_plates` can be `void`;
// `visitor_passes` can be `void`, `expired`, `revoked`, `cancelled` or
// `towed` (their CHECK constraints). `voided` is not written anywhere today
// and is accepted in case a unified table ever spells it that way.
const HISTORY_STATUSES = new Set(['void', 'voided', 'expired', 'cancelled', 'revoked', 'towed']);

export const SEGMENTS = Object.freeze([
  { id: 'pending', label: 'Needs review' },
  { id: 'approved', label: 'Approved' },
  { id: 'denied', label: 'Denied' },
  { id: 'history', label: 'History' },
]);
const SEGMENT_IDS = SEGMENTS.map(s => s.id);

function validUntilMs(row) {
  const t = Date.parse(row?.valid_until ?? '');
  return Number.isFinite(t) ? t : null;
}

/** A short-term pass the server still calls `active` whose end has passed. */
function endedOnClock(row, nowMs) {
  if (isLongTerm(row) || row?.status !== 'active') return false;
  const until = validUntilMs(row);
  return until !== null && until <= nowMs;
}

/**
 * `pending` | `approved` | `denied` | `history` | null. History depends on
 * the clock for a live short-term pass, so callers that already tick pass
 * their `now`; the default keeps one-off calls honest.
 */
export function segmentOf(row, nowMs = Date.now()) {
  if (HISTORY_STATUSES.has(row?.status) || endedOnClock(row, nowMs)) return 'history';
  return SEGMENT_BY_STATUS[row?.kind]?.[row?.status] || null;
}

/**
 * "Request tow" is offered on a pass that is on the lot or was: a short-term
 * pass that is Approved or in History, a long-term pass in History. Never on
 * a request still waiting, and never on a denied one.
 */
export function canRequestTow(row, nowMs = Date.now()) {
  const segment = segmentOf(row, nowMs);
  if (segment === 'history') return true;
  return segment === 'approved' && !isLongTerm(row);
}

// ── Normalisation, labels and search ──────────────────────────

/** Upper-case letters and digits only: `" #214 "` → `"214"`. */
export function normalizeUnit(text) {
  return String(text ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Same rule for plates: `"abc 1234"` → `"ABC1234"`. */
export function normalizePlate(text) {
  return normalizeUnit(text);
}

/** The unit as typed: the holder's own unit, or the unit a short-term pass visits. */
export function unitText(row) {
  return String((isLongTerm(row) ? row?.unit_number : row?.host_unit) ?? '').trim();
}

export function holderName(row) {
  return String((isLongTerm(row) ? row?.holder_name : row?.visitor_name) ?? '').trim();
}

export function plateText(row) {
  return String(row?.plate_text ?? '').trim();
}

/** `"214"` → `"Unit 214"`; a unit that already starts with a unit word stays as typed. */
export function unitLabel(typed) {
  const t = String(typed ?? '').trim();
  if (!t) return 'No unit given';
  return /^(unit|apt|apartment)\b/i.test(t) ? t : `Unit ${t}`;
}

function trimmed(value) {
  return String(value ?? '').trim();
}

/**
 * The car in words, "white Honda Civic": the server's `vehicle` display string
 * when it sent one (task B4); else the color, make and model joined, color in
 * lower case and make and model as typed; else the free-text description a
 * request carried before those fields existed; else ''.
 */
export function vehicleLine(row) {
  const shown = trimmed(row?.vehicle);
  if (shown) return shown;
  const parts = [trimmed(row?.vehicle_color).toLowerCase(), trimmed(row?.vehicle_make), trimmed(row?.vehicle_model)].filter(Boolean);
  return parts.length ? parts.join(' ') : trimmed(row?.vehicle_description);
}

/**
 * Plate, unit, name or car. Plate and unit match the search as one run of letters
 * and digits. The car matches word by word, each word normalised the same way,
 * so "white civic" finds "white Honda Civic" in either order. A search that
 * normalises to nothing keeps every row.
 */
export function matchesSearch(row, q) {
  const needle = normalizePlate(q);
  if (!needle) return true;
  if (normalizePlate(row?.plate_text).includes(needle) || normalizeUnit(unitText(row)).includes(needle)) return true;
  // The name on the pass, as typed, ignoring case and extra spaces ("pat ex" finds "Pat Example").
  const name = holderName(row).toLowerCase().replace(/\s+/g, ' ');
  const typed = String(q).trim().toLowerCase().replace(/\s+/g, ' ');
  if (name && typed && name.includes(typed)) return true;
  const car = normalizePlate(vehicleLine(row));
  if (!car) return false;
  return String(q).split(/\s+/).map(normalizePlate).filter(Boolean).every(word => car.includes(word));
}

// ── The vehicle cap ───────────────────────────────────────────

/** `properties.max_vehicles_per_unit` (1..10, CHECK-enforced) or null for no cap. */
export function capOf(property) {
  const n = Number(property?.max_vehicles_per_unit);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : null;
}

function createdMs(row) {
  const t = Date.parse(row?.created_at ?? '');
  return Number.isFinite(t) ? t : Infinity;
}

// Oldest first; the key breaks ties so the order never depends on payload order.
function byOldest(a, b) {
  const ta = createdMs(a);
  const tb = createdMs(b);
  if (ta !== tb) return ta < tb ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

// Long-term approved + pending rows per normalised unit. Short-term passes and
// rows without a unit never count (B1 counts the same population).
function capPopulation(rows) {
  const units = new Map();
  for (const row of rows || []) {
    if (!isLongTerm(row)) continue;
    const segment = segmentOf(row);
    if (segment !== 'approved' && segment !== 'pending') continue;
    const unit = normalizeUnit(unitText(row));
    if (!unit) continue;
    const entry = units.get(unit) || { approved: 0, pending: [] };
    if (segment === 'approved') entry.approved += 1;
    else entry.pending.push(row);
    units.set(unit, entry);
  }
  return units;
}

/** `{approved, pending}` long-term passes for one normalised unit. */
export function unitTally(rows, unitKey) {
  const entry = unitKey ? capPopulation(rows).get(unitKey) : null;
  return { approved: entry?.approved || 0, pending: entry?.pending.length || 0 };
}

/**
 * Keys of the pending requests that would put their unit over the cap. The
 * oldest requests keep the free slots; every newer one past them is over —
 * with one too many that is the newest pending row.
 */
export function overLimitKeys(rows, cap) {
  const over = new Set();
  if (cap == null) return over;
  for (const { approved, pending } of capPopulation(rows).values()) {
    const room = Math.max(0, cap - approved);
    for (const row of [...pending].sort(byOldest).slice(room)) over.add(row.key);
  }
  return over;
}

/** The unit group's count chip: `"2 of 2 vehicles · 1 approved, 1 pending"`. */
export function capChip(tally, cap) {
  const approved = tally?.approved || 0;
  const pending = tally?.pending || 0;
  const total = approved + pending;
  const parts = [approved && `${approved} approved`, pending && `${pending} pending`].filter(Boolean).join(', ');
  const tail = parts ? ` · ${parts}` : '';
  if (cap == null) return { text: `${total} ${total === 1 ? 'vehicle' : 'vehicles'}${tail}`, over: false };
  if (total > cap) return { text: `${total} vehicles, limit ${cap}${tail}`, over: true };
  return { text: `${total} of ${cap} ${cap === 1 ? 'vehicle' : 'vehicles'}${tail}`, over: false };
}

// ── Grouping and order ────────────────────────────────────────

/**
 * Needs review, grouped by normalised unit. Groups run oldest-request first,
 * and so do the rows inside each. The chip counts the unit's approved passes
 * as well as its pending ones, from every row — a search narrows what is
 * listed, never the cap math. A group holding only short-term requests has no
 * chip (they never count toward the cap).
 */
export function reviewGroups(rows, { q = '', cap = null } = {}) {
  const pending = (rows || []).filter(r => segmentOf(r) === 'pending' && matchesSearch(r, q)).sort(byOldest);
  const groups = new Map();
  for (const row of pending) {
    const key = normalizeUnit(unitText(row));
    let group = groups.get(key);
    if (!group) {
      group = { key, typed: [], rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
    const typed = unitText(row);
    if (typed && !group.typed.includes(typed)) group.typed.push(typed);
  }
  return [...groups.values()].map(group => {
    const tally = unitTally(rows, group.key);
    return {
      key: group.key,
      label: unitLabel(group.typed[0] || ''),
      variants: group.typed.slice(1),
      rows: group.rows,
      tally,
      chip: group.key && group.rows.some(isLongTerm) ? capChip(tally, cap) : null,
    };
  });
}

function decidedMs(row) {
  for (const value of [row?.reviewed_at, row?.created_at]) {
    const t = Date.parse(value ?? '');
    if (Number.isFinite(t)) return t;
  }
  return -Infinity;
}

/**
 * The moment a History row left service — the list carries no `expired_at`,
 * `cancelled_at` or `updated_at`, so it is the best of what it does carry:
 *   * a short-term pass that expired, or is `active` past its end:
 *     `valid_until`, the minute it ended;
 *   * void (which stamps `reviewed_at` on the server), revoked, cancelled,
 *     towed: `reviewed_at`, else `valid_until`, else `created_at`.
 */
export function leftServiceMs(row) {
  const until = validUntilMs(row);
  if (!isLongTerm(row) && (row?.status === 'expired' || row?.status === 'active') && until !== null) return until;
  for (const value of [row?.reviewed_at, row?.valid_until, row?.created_at]) {
    const t = Date.parse(value ?? '');
    if (Number.isFinite(t)) return t;
  }
  return -Infinity;
}

/**
 * Milliseconds until a live short-term pass lapses, measured from `nowMs`;
 * null for a long-term pass, a pass without an end, or one not Approved.
 * Negative once the end has passed (the row is then History anyway).
 */
export function timeLeftMs(row, nowMs = Date.now()) {
  if (isLongTerm(row) || segmentOf(row, nowMs) !== 'approved') return null;
  const until = validUntilMs(row);
  return until === null ? null : until - nowMs;
}

const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/**
 * Approved, Denied or History: one flat list. Approved puts the short-term
 * passes first, the one that lapses soonest at the top (that is the one the
 * office is about to get a call about), then the long-term passes by latest
 * decision. Denied is newest decision first; History newest departure first.
 */
export function decidedRows(rows, segment, q = '', nowMs = Date.now()) {
  const list = (rows || []).filter(r => segmentOf(r, nowMs) === segment && matchesSearch(r, q));
  if (segment === 'approved') {
    return list.sort((a, b) => {
      const la = timeLeftMs(a, nowMs);
      const lb = timeLeftMs(b, nowMs);
      if (la !== null && lb !== null && la !== lb) return la - lb;
      if (la !== null && lb === null) return -1;
      if (la === null && lb !== null) return 1;
      const ta = decidedMs(a);
      const tb = decidedMs(b);
      if (ta !== tb) return ta > tb ? -1 : 1;
      return byKey(a, b);
    });
  }
  const stamp = segment === 'history' ? leftServiceMs : decidedMs;
  return list.sort((a, b) => {
    const ta = stamp(a);
    const tb = stamp(b);
    if (ta !== tb) return ta > tb ? -1 : 1;
    return byKey(a, b);
  });
}

/** Rows per segment after the search — what the segmented control shows. */
export function segmentCounts(rows, q = '', nowMs = Date.now()) {
  const counts = { pending: 0, approved: 0, denied: 0, history: 0 };
  for (const row of rows || []) {
    const segment = segmentOf(row, nowMs);
    if (segment && matchesSearch(row, q)) counts[segment] += 1;
  }
  return counts;
}

// ── The 72-hour review window ─────────────────────────────────

function dayHours(ms) {
  const hours = Math.floor(ms / HOUR);
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest ? `${days}d ${rest}h` : `${days}d`;
}

// Minutes under an hour, hours under a day, then days and hours.
function span(ms) {
  if (ms < HOUR) return `${Math.max(1, Math.floor(ms / MINUTE))}m`;
  if (ms < 24 * HOUR) return `${Math.floor(ms / HOUR)}h`;
  return dayHours(ms);
}

/**
 * A long-term request's chip: green with more than a day of protection left,
 * amber in the last 24 hours, red once the window has passed (it still waits
 * for a person — nothing auto-declines). Text always carries the meaning.
 */
export function protectionChip(createdAt, nowMs) {
  const t = Date.parse(createdAt ?? '');
  if (!Number.isFinite(t) || !Number.isFinite(nowMs)) return null;
  const left = REVIEW_WINDOW_HOURS * HOUR - Math.max(0, nowMs - t);
  if (left > 24 * HOUR) return { tone: 'green', text: `${dayHours(left)} left` };
  if (left > 0) {
    const hours = Math.floor(left / HOUR);
    return { tone: 'amber', text: `${hours >= 1 ? `${hours}h` : span(left)} left` };
  }
  const ended = -left < MINUTE ? 'just now' : `${span(-left)} ago`;
  return { tone: 'red', text: `Protection ended ${ended} — still needs a decision` };
}

/** A short-term request is not protected while it waits (B2), so its chip is elapsed time only. */
export function waitingChip(createdAt, nowMs) {
  const t = Date.parse(createdAt ?? '');
  if (!Number.isFinite(t) || !Number.isFinite(nowMs)) return null;
  const waited = Math.max(0, nowMs - t);
  return { tone: 'neutral', text: waited < MINUTE ? 'Just now' : `Waiting ${span(waited)}` };
}

export function ageChip(row, nowMs) {
  if (segmentOf(row, nowMs) !== 'pending') return null;
  return isLongTerm(row) ? protectionChip(row.created_at, nowMs) : waitingChip(row.created_at, nowMs);
}

// ── Denial reasons ────────────────────────────────────────────
//
// The sheet's radio list, in the agreed order. A choice writes ONE sentence
// into the existing free-text `reason`; the decision email interpolates it as
// "…was not approved: <reason>." (services/apartment_notify.py), so none of
// these end in a period — the email adds it.

export const DENY_REASONS = Object.freeze([
  { id: 'document_missing', label: 'A document is missing' },
  { id: 'document_unreadable', label: 'A document is unreadable or cut off' },
  { id: 'name_mismatch', label: "The name on the documents doesn't match the lease" },
  { id: 'plate_mismatch', label: "The plate in the photo doesn't match the plate entered" },
  { id: 'not_leaseholder', label: "You're not listed as a leaseholder for this unit" },
  { id: 'over_cap', label: 'This unit already has the maximum number of vehicles' },
  { id: 'other', label: 'Other (explain)' },
]);

/**
 * The proof-of-insurance check (properties.require_insurance): the document is
 * there to show the person's address here, so a wrong or old address gets its
 * own reason. Offered right after the name reason, only where the property asks
 * for proof of insurance or the request carries one.
 */
export const ADDRESS_MISMATCH_REASON = Object.freeze({
  id: 'address_mismatch', label: "The proof of insurance doesn't show the address here",
});

/** The deny sheet's reasons for this request: the seven, plus the address reason where insurance applies. */
export function denyReasonsFor(row, { requireInsurance = false } = {}) {
  if (!requireInsurance && !(row && row.has_insurance === true)) return DENY_REASONS;
  const at = DENY_REASONS.findIndex(r => r.id === 'name_mismatch') + 1;
  return [...DENY_REASONS.slice(0, at), ADDRESS_MISMATCH_REASON, ...DENY_REASONS.slice(at)];
}

const REASON_SENTENCES = {
  address_mismatch: () => "Your proof of insurance doesn't show your address at this property — please send your request again with an insurance declarations page or insurance card that lists your name and your address here",
  document_missing: () => 'A required document was missing from your request — please send it again with every document attached',
  document_unreadable: () => 'One of your documents was hard to read or cut off — please send your request again with a clear photo of the whole document',
  name_mismatch: () => "The name on your documents doesn't match the lease — please send your request again with documents in a leaseholder's name",
  plate_mismatch: () => "The plate in your photo doesn't match the plate number you entered — please check the number and send your request again",
  not_leaseholder: () => "You're not listed as a leaseholder for this unit, so a long-term parking pass isn't available — you can still ask for a short-term parking pass",
  over_cap: (cap) => (cap
    ? `This unit has already reached its limit of ${cap} vehicles — ask the office if one of them should be removed`
    : 'This unit has already reached its vehicle limit — ask the office if one of them should be removed'),
};

export const OTHER_MAX = 500;

/**
 * The reason text to send, or null when there is nothing valid to send yet.
 * "Other" is the manager's own words, whitespace collapsed and the trailing
 * period dropped (the email adds one); it needs two characters.
 */
export function denyReasonText(id, otherText = '', { cap = null } = {}) {
  if (id === 'other') {
    const text = String(otherText ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, OTHER_MAX)
      .replace(/[.\s]+$/, '');
    return text.length >= 2 ? text : null;
  }
  const sentence = REASON_SENTENCES[id];
  return sentence ? sentence(cap) : null;
}

/** The body line the decision email builds (`build_decision_body`), for the live preview. */
export function decisionEmailLine({ propertyName = '', reason = '' } = {}) {
  const where = propertyName ? ` at ${propertyName}` : '';
  return `Your parking registration${where} was not approved${reason ? `: ${reason}.` : '.'} If you have questions, please reply to this email.`;
}

/** The email's note when the property asks for it (`reject_tow_disclaimer`), quoted for the preview. */
export const TOW_NOTE = "Please note: vehicles parked on the property without an approved parking pass are subject to tow at the vehicle owner's expense.";

/** Which reason the sheet opens on: over limit from that button, missing when a document is. */
export function initialDenyReason(row, { viaOverLimit = false, requireRegistration = false, requireLease = true, requireInsurance = false } = {}) {
  if (viaOverLimit) return 'over_cap';
  if (missingDocs(row, { requireRegistration, requireLease, requireInsurance }).length) return 'document_missing';
  return null;
}

// ── Evidence ──────────────────────────────────────────────────

/**
 * The documents to show beside a request, in the order the manager checks
 * them, each with the typed value it should prove. Long-term requests carry
 * five (the vehicle photo is optional — task B3, spec R2b); short-term
 * requests only ever carry a plate photo and a photo ID. The plate photo also
 * names the car on the request (task F5b), so the manager can match the car
 * in the photo.
 *
 * Proof of insurance (`has_insurance`, 2026-11-30) is a sixth, after the lease,
 * where the property asks for it (`requireInsurance`) or one came anyway. It
 * should name the person and show their address here: the property's address
 * (`propertyAddress`) and their unit. Nothing reads the document; the office
 * checks the match by eye.
 */
export function evidenceCards(row, { requireLease = true, requireInsurance = false, propertyAddress = '' } = {}) {
  const plate = plateText(row);
  const name = holderName(row);
  const unit = unitText(row);
  const car = vehicleLine(row);
  const plateLine = plate ? `Should show ${plate}` : 'Should show the plate on this request';
  const nameLine = name ? `Should name ${name}` : 'Should name the person on this request';
  const plateCard = { which: 'plate', title: 'Plate photo', short: 'Plate', present: !!row?.has_plate, should: car ? [plateLine, car] : [plateLine] };
  const idCard = { which: 'id', title: 'Photo ID', short: 'ID', present: !!row?.has_id, should: [nameLine] };
  if (!isLongTerm(row)) return [plateCard, idCard];
  const leaseLine = name && unit ? `Should name ${name} and unit ${unit}`
    : name ? `Should name ${name}`
      : unit ? `Should show unit ${unit}`
        : 'Should name a leaseholder';
  // A property that does not ask for the lease: a lease that came anyway is shown as usual, none is "not required".
  const leasePresent = !!row?.has_lease;
  const leaseCard = { which: 'lease', title: 'Lease', short: 'Lease', present: leasePresent, should: [leaseLine] };
  if (!requireLease && !leasePresent) leaseCard.notRequired = true;
  const cards = [
    plateCard,
    { which: 'vehicle', title: 'Vehicle photo', short: 'Car', present: !!row?.has_vehicle_photo, should: [plateLine] },
    { which: 'registration', title: 'Registration', short: 'Registration', present: !!row?.has_registration, should: [plateLine, "Should be in a leaseholder's name"] },
    idCard,
    leaseCard,
  ];
  // Most properties never ask for it: no card at all there, unless one came anyway.
  const insurancePresent = !!row?.has_insurance;
  if (requireInsurance || insurancePresent) {
    cards.push({ which: 'insurance', title: 'Proof of insurance', short: 'Insurance', present: insurancePresent, should: [nameLine, insuranceAddressLine(propertyAddress, unit)] });
  }
  return cards;
}

/** "Should show 1901 West Blvd, unit 214": the address the proof of insurance must carry. */
export function insuranceAddressLine(propertyAddress, unit) {
  const address = trimmed(propertyAddress);
  const u = trimmed(unit);
  if (address && u) return `Should show ${address}, unit ${u}`;
  if (address) return `Should show ${address}`;
  return u ? `Should show the address here, unit ${u}` : 'Should show the address here';
}

/** The scoped docs proxy path (`GET /apartment/docs/{kind}/{id}/{which}`). */
export function docPath(row, which) {
  return `/apartment/docs/${row.kind}/${encodeURIComponent(row.id)}/${which}`;
}

// Documents a request may leave out: never "missing", never a deny reason.
const OPTIONAL_DOCS = new Set(['vehicle']);

/** Expected documents the row lacks; the registration card and proof of insurance only where the property requires them. */
export function missingDocs(row, { requireRegistration = false, requireLease = true, requireInsurance = false } = {}) {
  return evidenceCards(row, { requireLease, requireInsurance })
    .filter(card => !card.present && !card.notRequired && !OPTIONAL_DOCS.has(card.which) && (card.which !== 'registration' || requireRegistration))
    .map(card => card.which);
}

/**
 * A bounded cache of document fetches (promises of Blobs), keyed by docs path,
 * so a list thumbnail and the detail card it opens fetch once. A rejected
 * fetch is forgotten so "Try again" goes back to the network; past `limit`
 * the least recently used entry goes. The page owns one per mount.
 */
export function createDocCache(fetcher, limit = 40) {
  const entries = new Map();
  return {
    get(path) {
      if (entries.has(path)) {
        const hit = entries.get(path);
        entries.delete(path);
        entries.set(path, hit);
        return hit;
      }
      const pending = Promise.resolve()
        .then(() => fetcher(path))
        .catch(err => {
          if (entries.get(path) === pending) entries.delete(path);
          throw err;
        });
      entries.set(path, pending);
      while (entries.size > limit) entries.delete(entries.keys().next().value);
      return pending;
    },
  };
}

/** `pdf` | `image` | `none` from the served type. HEIC counts as an image: the browser decides. */
export function previewKind(type) {
  const t = String(type ?? '').toLowerCase();
  if (t.includes('pdf')) return 'pdf';
  if (t.startsWith('image/')) return 'image';
  return 'none';
}

const DOWNLOAD_EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'application/pdf': '.pdf',
};

/** `plate-ABC1234.heic` — what Download saves when the browser cannot preview a file. */
export function downloadName(row, which, type) {
  const plate = normalizePlate(row?.plate_text) || 'document';
  return `${which}-${plate}${DOWNLOAD_EXTENSIONS[String(type ?? '').toLowerCase()] || ''}`;
}

// ── URL state (`?status=&q=`) ─────────────────────────────────

const Q_MAX = 40;

export function readQueueQuery(search) {
  const params = new URLSearchParams(String(search ?? '').replace(/^\?/, ''));
  const status = params.get('status');
  return {
    status: SEGMENT_IDS.includes(status) ? status : 'pending',
    q: (params.get('q') ?? '').trim().slice(0, Q_MAX),
  };
}

/**
 * The queue's starting segment and search, and whether it keeps them in the
 * URL. The full queue reads `?status=&q=`; the office's Today card
 * (`pendingOnly`) is always "Needs review", unsearched, and leaves the URL
 * alone (it shares the page with other sections); `segment` opens an embedded
 * queue on that segment, also leaving the URL alone.
 */
export function queueStateFor({ pendingOnly = false, search = '', segment = null } = {}) {
  if (pendingOnly) return { segment: 'pending', q: '', syncUrl: false };
  // Embedded on another screen (Vehicles at a property with no camera): its
  // own segment, and the URL left alone, like the Today card.
  if (segment && SEGMENT_IDS.includes(segment)) return { segment, q: '', syncUrl: false };
  const { status, q } = readQueueQuery(search);
  return { segment: status, q, syncUrl: true };
}

/** The new `location.search`: every other parameter kept, defaults left out. */
export function writeQueueQuery(search, { status = 'pending', q = '' } = {}) {
  const params = new URLSearchParams(String(search ?? '').replace(/^\?/, ''));
  params.delete('status');
  params.delete('q');
  if (status !== 'pending' && SEGMENT_IDS.includes(status)) params.set('status', status);
  const query = String(q ?? '').trim().slice(0, Q_MAX);
  if (query) params.set('q', query);
  const out = params.toString();
  return out ? `?${out}` : '';
}

// ── Decisions ─────────────────────────────────────────────────

/** The decision route for a row: approve, reject, void, or extend (short-term only). */
export function actionPath(row, action) {
  return `/apartment/passes/${row.kind}/${encodeURIComponent(row.id)}/${action}`;
}

// The columns a decision response can change. `reviewed_by` is deliberately
// not among them: the list carries no reviewer, so the queue shows times only.
const DECISION_COLUMNS = ['status', 'valid_from', 'valid_until', 'reject_reason', 'reviewed_at'];

/** The decision columns of an approve / reject / void / extend response. */
export function serverPatch(out) {
  const patch = {};
  for (const column of DECISION_COLUMNS) {
    if (out && out[column] !== undefined) patch[column] = out[column];
  }
  return patch;
}

/** A new list with one row merged with `patch`; every other row keeps its identity. */
export function patchRows(rows, key, patch) {
  const at = (rows || []).findIndex(r => r.key === key);
  if (at === -1) return rows;
  const next = rows.slice();
  next[at] = { ...rows[at], ...patch };
  return next;
}

/** Extend's hours field: a whole number from 1 to 72 (the route's own bounds), else null. */
export function parseExtendHours(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const hours = Number(text);
  return hours >= 1 && hours <= 72 ? hours : null;
}

/** `tel:` link for a typed phone number, or null when there is nothing to dial. */
export function telHref(phone) {
  const digits = String(phone ?? '').replace(/[^\d+]/g, '');
  return /\d/.test(digits) ? `tel:${digits}` : null;
}

/** What an approval changes on the row before the server answers. */
export function approvedPatch(row, nowIso) {
  return { status: isLongTerm(row) ? 'approved' : 'active', reviewed_at: nowIso };
}

/** The request "Next request" opens: the first one left in queue order. */
export function nextPendingKey(rows, { cap = null, q = '', after = null } = {}) {
  for (const group of reviewGroups(rows, { q, cap })) {
    for (const row of group.rows) if (row.key !== after) return row.key;
  }
  return null;
}

/** A failed approve / deny / void / extend, in words, and whether to reload the list. */
export function actionError(err, verb) {
  const status = err?.status;
  if (status === 401) return { text: 'Your session ended. Sign in again to continue.', refresh: false };
  if (status === 404) return { text: 'This request is no longer on file — refreshing the list.', refresh: true };
  if (status === 409) return { text: 'This request was already updated elsewhere — refreshing the list.', refresh: true };
  if (!status) return { text: `Couldn't ${verb} — check the connection and try again.`, refresh: false };
  return { text: `Couldn't ${verb}. Try again.`, refresh: false };
}

// ── Empty state and display lines ─────────────────────────────

// The `?role=` value apt.js reads to open the long-term form (task F2). An API
// word, not copy.
const LONG_TERM_ROLE = 'resident';

/** The apartment registration link a manager hands out (task F2's format). */
export function registrationLink(origin, qrCodeId) {
  if (!origin || !qrCodeId) return null;
  return `${origin}/apt/${encodeURIComponent(qrCodeId)}?role=${LONG_TERM_ROLE}`;
}

/** Approved long-term passes — "vehicles approved" in the empty state. */
export function approvedVehicleCount(rows) {
  return (rows || []).filter(r => isLongTerm(r) && r.status === 'approved').length;
}

export function allCaughtUpLine(count, propertyName) {
  return `All caught up. ${count} ${count === 1 ? 'vehicle' : 'vehicles'} approved at ${propertyName || 'this property'}.`;
}

/**
 * The "when" line on a row: times only — the list payload carries no reviewer
 * name, so none is shown. A live short-term pass says when it ends instead.
 */
export function decisionLine(row) {
  const stamp = (value, word) => {
    const label = fmtET(value);
    return label ? `${word} ${label}` : word;
  };
  if (!isLongTerm(row) && row?.status === 'active' && row?.valid_until) return stamp(row.valid_until, 'Ends');
  switch (row?.status) {
    case 'pending': return stamp(row.created_at, 'Submitted');
    case 'approved':
    case 'active': return stamp(row.reviewed_at, 'Approved');
    case 'rejected': return stamp(row.reviewed_at, 'Denied');
    case 'void':
    case 'voided': return stamp(row.reviewed_at, 'Voided');
    case 'expired': return stamp(row.valid_until, 'Expired');
    case 'cancelled': return stamp(row.reviewed_at || row.valid_until, 'Cancelled');
    case 'revoked': return stamp(row.reviewed_at || row.valid_until, 'Revoked');
    case 'towed': return stamp(row.reviewed_at || row.valid_until, 'Towed');
    default: return stamp(row?.created_at, 'Submitted');
  }
}

const STATUS_TAGS = {
  pending: { tone: 'amber', text: 'Needs review' },
  approved: { tone: 'green', text: 'Approved' },
  active: { tone: 'green', text: 'Approved' },
  rejected: { tone: 'red', text: 'Denied' },
  void: { tone: 'neutral', text: 'Voided' },
  expired: { tone: 'neutral', text: 'Ended' },
  cancelled: { tone: 'neutral', text: 'Cancelled' },
  revoked: { tone: 'neutral', text: 'Revoked' },
  towed: { tone: 'neutral', text: 'Towed' },
};

/** A status tag is never colour alone. A live short-term pass past its end reads "Ended", not "Approved". */
export function statusTag(row, nowMs = Date.now()) {
  if (endedOnClock(row, nowMs)) return STATUS_TAGS.expired;
  // A long-term pass cancelled through the soft-cancel route keeps its status but is no longer active.
  if (row?.active === false && (row?.status === 'approved' || row?.status === 'pending')) return STATUS_TAGS.cancelled;
  return STATUS_TAGS[row?.status] || { tone: 'neutral', text: 'Unknown status' };
}

// How a History row says why and when it left service.
const HISTORY_WORDS = {
  active: 'Expired',
  expired: 'Expired',
  void: 'Voided',
  voided: 'Voided',
  cancelled: 'Cancelled',
  revoked: 'Revoked',
  towed: 'Towed',
};

const ET_DAY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });
const ET_DAY_CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * The History chip: "Expired Nov 6, 3:10 PM" (the minute a short-term pass
 * ended matters) or "Voided Nov 5" (the day is what a manager looks up), in
 * Eastern time. Null outside History, so it slots in where the age chip does.
 */
export function historyChip(row, nowMs = Date.now()) {
  if (segmentOf(row, nowMs) !== 'history') return null;
  const word = HISTORY_WORDS[row?.status] || 'Ended';
  const at = leftServiceMs(row);
  if (!Number.isFinite(at)) return { tone: 'neutral', text: word };
  const stamp = word === 'Expired' ? ET_DAY_CLOCK.format(new Date(at)) : ET_DAY.format(new Date(at));
  return { tone: 'neutral', text: `${word} ${stamp}` };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * `tag_expiration` is a bare `YYYY-MM-DD` calendar day. It is read as text, so
 * no time zone can shift it; anything else is shown as stored.
 */
export function tagDateLabel(date) {
  const text = String(date ?? '');
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(text);
  const month = m ? MONTHS[Number(m[1]) - 1] : null;
  const day = m ? Number(m[2]) : 0;
  return month && day >= 1 && day <= 31 ? `${month} ${day}` : text;
}

/** "Long-term pass" / "Short-term pass" — the only pass names the queue uses. */
export function passTypeLabel(row) {
  return isLongTerm(row) ? 'Long-term pass' : 'Short-term pass';
}

// ── History at this unit (build plan B1 `?unit=`, F2) ────────
//
// `GET /apartment/passes/history?unit=` answers every pass the unit ever had,
// long- and short-term, newest first. The detail shows it under the request
// so a manager sees the household's pattern before deciding.

const HISTORY_STATUS_TAGS = {
  pending: { tone: 'amber', text: 'Needs review' },
  approved: { tone: 'green', text: 'Approved' },
  active: { tone: 'green', text: 'Approved' },
  rejected: { tone: 'red', text: 'Denied' },
  void: { tone: 'neutral', text: 'Voided' },
  voided: { tone: 'neutral', text: 'Voided' },
  expired: { tone: 'neutral', text: 'Ended' },
  cancelled: { tone: 'neutral', text: 'Cancelled' },
  revoked: { tone: 'neutral', text: 'Revoked' },
  towed: { tone: 'neutral', text: 'Towed' },
};

export function historyStatusTag(status) {
  return HISTORY_STATUS_TAGS[status] || { tone: 'neutral', text: 'Unknown status' };
}

/** A history entry's kind is the server's `permanent` / `temporary` token; the office reads Long-term / Short-term. */
export function historyKindLabel(entry) {
  return entry?.kind === 'permanent' || entry?.kind === 'resident' || entry?.kind === 'long_term' ? 'Long-term pass' : 'Short-term pass';
}

/**
 * The entries of a history payload, newest first, without the pass being
 * looked at (its own row is above). Entries keep the server's fields: `id`,
 * `kind`, `status`, `plate`, `name`, `unit`, `created_at`, `valid_until`,
 * `reject_reason`; `name` and `unit` are absent for a partner.
 */
export function unitHistoryRows(payload, { excludeId = null } = {}) {
  const entries = Array.isArray(payload?.entries) ? payload.entries : [];
  return entries
    .filter(e => e && (excludeId === null || String(e.id) !== String(excludeId)))
    .sort((a, b) => {
      const ta = Date.parse(a?.created_at ?? '') || 0;
      const tb = Date.parse(b?.created_at ?? '') || 0;
      return tb - ta;
    });
}

/** "Short-term pass · ABC1234 · Pat Example" — one line per earlier pass. */
export function historyEntryLine(entry) {
  const plate = String(entry?.plate ?? entry?.plate_text ?? '').trim();
  const name = String(entry?.name ?? '').trim();
  return [historyKindLabel(entry), plate || null, name || null].filter(Boolean).join(' · ');
}

/** "Filed Wed Oct 8, 9:14 PM ET · ended Thu Oct 9, 9:14 PM ET". */
export function historyWhenLine(entry) {
  const filed = fmtET(entry?.created_at);
  const until = fmtET(entry?.valid_until);
  if (!filed && !until) return '';
  return `${filed ? `Filed ${filed}` : ''}${filed && until ? ' · ' : ''}${until ? `ended ${until}` : ''}`;
}

export const UNIT_HISTORY_EMPTY = 'No earlier parking passes at this unit.';

// ── The office's Today card (pending only) ────────────────────

/** Requests waiting for a decision, the one that has waited longest first. */
export function pendingOldestFirst(rows, nowMs = Date.now()) {
  return (rows || [])
    .filter(r => segmentOf(r, nowMs) === 'pending')
    .sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
}

const ET_KEY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const ET_TIME = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
const ET_WEEKDAY_DAY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' });

/** When a request came in, short: "today 9:12 AM", "yesterday 6:05 PM", else "Mon Nov 9" (Charlotte time). */
export function submittedShort(createdAt, nowMs = Date.now()) {
  const t = Date.parse(createdAt ?? '');
  if (!Number.isFinite(t)) return '';
  const day = ET_KEY.format(new Date(t));
  if (day === ET_KEY.format(new Date(nowMs))) return `today ${ET_TIME.format(new Date(t))}`;
  // The calendar day before today, by date arithmetic on the key (a day is
  // not always 24 hours in Charlotte).
  const [y, m, d] = ET_KEY.format(new Date(nowMs)).split('-').map(Number);
  const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  if (day === yesterday) return `yesterday ${ET_TIME.format(new Date(t))}`;
  return ET_WEEKDAY_DAY.format(new Date(t)).replace(',', '');
}

/**
 * The review-window chip, only when it needs the office: the last 24 hours of
 * a long-term request's protection, or past it. A fresh request says nothing
 * beyond when it came in.
 */
export function attentionChip(row, nowMs = Date.now()) {
  const chip = ageChip(row, nowMs);
  return chip && isLongTerm(row) && chip.tone !== 'green' ? chip : null;
}

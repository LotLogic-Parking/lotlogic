// ── The property page, simplified (Gabe approved the mockup 2026-11-30) ──
//
// What a platform admin (LotLogic staff) and a tow company see when they open
// an apartment property: a header with the plate check, ONE "Needs attention"
// list, and three tabs (On the property now · Parking passes · History). The
// office keeps Today / Vehicles, Stevenson's keeps its classic page, a truck
// plaza keeps its own page (docs/property-page.md says who gets which).
//
// Pure: the page's own payloads in, words and targets out. No fetching, no
// DOM. `scripts/propertyPage.test.mjs` covers it.
//
// Copy rule (CLAUDE.md): only "parking pass"; never a fee or an amount; and
// no camera anywhere (decision 2026-11-30, "dont show cameras"): a row says
// when the car was seen, never which camera saw it.

import { fmtETClock } from './holdTime.js';
import { carLine, groupCars, passMinutesLeft } from './officeCars.js';
import { spanPhrase } from './presence.js';
import { isDispatched, registerMinutesLeft } from './passes.js';
import { isLongTerm, leftServiceMs, segmentOf, unitText } from './permitsQueue.js';
import { isPastDeadline } from './bootRequests.js';
import { plateVerdict } from './officeToday.js';

const str = (v) => String(v ?? '').trim();
const ms = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const t = Date.parse(v ?? '');
  return Number.isFinite(t) ? t : null;
};
const plateKey = (p) => str(p).toUpperCase().replace(/[^A-Z0-9]/g, '');

// ── Who gets which page ───────────────────────────────────────

/**
 * Which property page a session gets.
 *   'plaza'   a truck plaza: its own page (Parking Log, evidence, history), every role
 *   'office'  the leasing office (owner, not a platform admin, not Stevenson's): Today / Vehicles
 *   'classic' an owner session at a classic property (Stevenson's): the page as it was
 *   'lotlogic' a platform admin (owner + is_platform_admin) at an apartment: the office's
 *             Today / Vehicles, with LotLogic's places behind More (Gabe, 2026-11-30:
 *             "I want the office redesign for our side as well"; no cameras anywhere on it)
 *   'simple'  everyone else at an apartment: tow companies (also "View as Partner", whose
 *             session is the partner's), the page this module describes
 */
export function pageModeFor({ propertyType, isOwner = false, platformAdmin = false, classic = false } = {}) {
  if (propertyType === 'truck_plaza') return 'plaza';
  if (isOwner && !platformAdmin && !classic) return 'office';
  if (isOwner && classic) return 'classic';
  if (isOwner && platformAdmin) return 'lotlogic';
  return 'simple';
}

// ── Tabs and the places behind them ──────────────────────────

/** The three tabs, in order. `short` is the phone's segmented row. */
export const PP_TABS = Object.freeze([
  Object.freeze({ id: 'now', label: 'On the property now', short: 'Now' }),
  Object.freeze({ id: 'passes', label: 'Parking passes', short: 'Passes' }),
  Object.freeze({ id: 'history', label: 'History', short: 'History' }),
]);
export const TAB_IDS = PP_TABS.map(t => t.id);

/** LotLogic's screen (`pageModeFor` 'lotlogic'): the office's Today | Vehicles switch. */
export const LOTLOGIC_TABS = Object.freeze(['today', 'vehicles']);

/**
 * Places that are not tabs: each opens over the tabs with a way back. Parking
 * passes, History and Request enforcement are places on LotLogic's screen
 * only (on the simplified page the first two are tabs).
 */
export const PLACE_TITLES = Object.freeze({
  requests: 'Requests',
  review: 'Plate reads to check',
  stuck: 'Tow notices not sent',
  settings: 'Settings',
  passes: 'Parking passes',
  history: 'History',
  boots: 'Request enforcement',
  cameras: 'Live cameras',
  dnt: 'Do not tow list',
});

/**
 * LotLogic's More, in order. Settings holds the rules and the QR codes, never camera setup.
 * Gabe, 2026-12-08: "take off plate read to checks and tow notices not sent".
 */
export const LOTLOGIC_MORE = Object.freeze(['settings', 'requests', 'passes', 'history', 'boots']);

/**
 * LotLogic's places: More's, plus Live cameras (the PTZ live view and pan/tilt,
 * pages/LiveCameras.jsx), which More lists last and only for a property with cameras
 * that LotLogic's camera admins can watch. Owner, 2026-12-15: "they should be accessed
 * via the properties tab, when I open its assigned property".
 */
export const LOTLOGIC_PLACES = Object.freeze([...LOTLOGIC_MORE, 'cameras', 'dnt']);

/**
 * LotLogic's places at this property, in More's order. A strip mall
 * (properties.is_strip_mall) has a Do not tow list where the others have Parking
 * passes (owner, 2026-12-15: "the strip malls will only have a do not tow list no
 * passes"); Live cameras comes last where there are cameras to watch.
 */
export function lotlogicPlacesFor({ cameras = false, stripMall = false } = {}) {
  const base = stripMall ? LOTLOGIC_MORE.map(id => (id === 'passes' ? 'dnt' : id)) : [...LOTLOGIC_MORE];
  return cameras ? [...base, 'cameras'] : base;
}

/** The views inside "On the property now": photo cards, the full list, and (tow company) the lot status. */
export function nowViewsFor({ isPartner = false } = {}) {
  return isPartner
    ? [{ id: 'cards', label: 'Cards' }, { id: 'lotstatus', label: 'Lot status' }, { id: 'list', label: 'List' }]
    : [{ id: 'cards', label: 'Cards' }, { id: 'list', label: 'List' }];
}

/** The views inside History: what happened here, and (LotLogic) the visits and busy hours. */
export function historyViewsFor({ isPartner = false } = {}) {
  return isPartner
    ? [{ id: 'activity', label: 'Activity' }]
    : [{ id: 'activity', label: 'Activity' }, { id: 'visits', label: 'Visits and busy hours' }];
}

/**
 * The "More" menu: the places that are not tabs, for this role (`lotlogic`: LotLogic's
 * screen; `cameras`: this property has live cameras this login may watch; `stripMall`:
 * a do-not-tow list instead of parking passes).
 */
export function moreItemsFor({ isPartner = false, isOwner = false, lotlogic = false, cameras = false, stripMall = false } = {}) {
  if (lotlogic) return lotlogicPlacesFor({ cameras, stripMall }).map(id => ({ id, label: PLACE_TITLES[id] }));
  const items = [{ id: 'requests', label: 'Requests' }];
  if (isOwner && !isPartner) {
    items.push({ id: 'review', label: PLACE_TITLES.review });
    items.push({ id: 'stuck', label: PLACE_TITLES.stuck });
  }
  return items;
}

/**
 * Where an old section id lands (a deep link `?section=`, a remembered chip,
 * or a call like "Request tow" that asks for a section by its old name).
 * Returns `{view, sub?}`: `view` is a tab id or a place id. Unknown → null.
 * `lotlogic`: on LotLogic's screen, where the cars are Today / Vehicles and
 * Parking passes and History are places. A link to the old Cameras chip opens
 * Settings, which has no camera setup there.
 */
export function viewForSection(section, { lotlogic = false } = {}) {
  if (lotlogic) {
    switch (section) {
      case 'now': case 'today': case 'review': case 'stuck': return { view: 'today' };
      case 'passes': case 'live': return { view: 'vehicles' };
      case 'log': return { view: 'passes' };
      case 'history': return { view: 'history', sub: 'activity' };
      case 'traffic': return { view: 'history', sub: 'visits' };
      case 'requests': case 'boots': return { view: section };
      case 'all': case 'qr': case 'cameras': case 'settings': return { view: 'settings' };
      default: return null;
    }
  }
  switch (section) {
    case 'now': case 'today': return { view: 'now', sub: 'cards' };
    case 'passes': case 'live': return { view: 'now', sub: 'list' };
    case 'lotstatus': return { view: 'now', sub: 'lotstatus' };
    case 'log': return { view: 'passes' };
    case 'history': return { view: 'history', sub: 'activity' };
    case 'traffic': return { view: 'history', sub: 'visits' };
    case 'requests': return { view: 'requests' };
    case 'review': return { view: 'review' };
    case 'stuck': return { view: 'stuck' };
    case 'all': case 'qr': case 'cameras': case 'settings': return { view: 'settings' };
    default: return null;
  }
}

/**
 * A view the role may open, or the role's home ('now'). The plate reads and
 * the tow notices are LotLogic's (owner sessions). Settings opens for every
 * role, as its button always did; what is inside is gated there (QR codes for
 * owners, camera setup for platform admins).
 */
export function allowedView(target, { isOwner = false, isPartner = false, lotlogic = false, cameras = false, stripMall = false } = {}) {
  const t = target && typeof target === 'object' ? target : null;
  if (lotlogic) {
    const places = lotlogicPlacesFor({ cameras, stripMall });
    if (!t || !(LOTLOGIC_TABS.includes(t.view) || places.includes(t.view))) return { view: 'today' };
    if (t.view === 'history' && !historyViewsFor({}).some(v => v.id === t.sub)) return { ...t, sub: 'activity' };
    return t;
  }
  if (!t || !t.view) return { view: 'now', sub: 'cards' };
  const ownerOnly = ['review', 'stuck'];
  if (ownerOnly.includes(t.view) && (!isOwner || isPartner)) return { view: 'now', sub: 'cards' };
  if (t.view === 'now' && t.sub && !nowViewsFor({ isPartner }).some(v => v.id === t.sub)) return { ...t, sub: 'cards' };
  if (t.view === 'history' && t.sub && !historyViewsFor({ isPartner }).some(v => v.id === t.sub)) return { ...t, sub: 'activity' };
  return t;
}

/**
 * Which of the page's own minute-by-minute reads run while `pp` is open. A
 * view that reads the same thing itself, and hands each answer up to the
 * page, takes over: Now › List polls the cars on the property every 30 s,
 * the approval queue on Parking passes polls the passes, and Requests polls
 * its list every 30 s. Everything shown still refreshes within a minute,
 * from one read instead of two. `passesQueue` is false when the property has
 * no pass flow (the upsell shows instead of the queue).
 */
export function pagePolls(pp, { passesQueue = true, lotlogic = false } = {}) {
  const view = pp?.view;
  // LotLogic's screen: Today and Vehicles read the cars, the pauses and the
  // boot requests themselves, and the Parking passes place hands its rows up.
  // The page reads the passes only for History, and the open requests for
  // More's count (except on Requests, which reads its own).
  if (lotlogic) {
    return { presence: false, boots: false, pauses: false, permits: view === 'history', requests: view !== 'requests' };
  }
  return {
    presence: !(view === 'now' && pp?.sub === 'list'),
    permits: !(view === 'passes' && passesQueue),
    requests: view !== 'requests',
  };
}

// ── The header ───────────────────────────────────────────────

/** "14801 Statesville Rd · N Style Towing · 45 units": what is known, nothing guessed. */
export function headerLine({ address, towName, units } = {}) {
  const n = Number(units);
  const unitsText = Number.isInteger(n) && n > 0 ? `${n} ${n === 1 ? 'unit' : 'units'}` : '';
  return [str(address), str(towName), unitsText].filter(Boolean).join(' · ');
}

/** The plate check's answer, without the office's "approve or deny it below". */
export function checkVerdict(found, propertyName = '') {
  const v = plateVerdict(found, propertyName);
  if (!v) return v;
  return { ...v, detail: v.detail.split(' · ').filter(p => p !== 'approve or deny it below').join(' · ') };
}

// ── On the property now ──────────────────────────────────────

/** The status words on a card's photo, for LotLogic and the tow company (the office's say "Waiting for you"). */
export const CAR_STATUS_TEXT = Object.freeze({
  none: 'No parking pass',
  soon: 'Pass ends soon',
  wait: 'Waiting for approval',
  pass: 'Parking pass',
});

/** The card's line: the office's words, with "waiting for approval" in place of "waiting for you". */
export function carLineFor(row, now = Date.now()) {
  return carLine(row, now, { audience: 'lotlogic' });
}

/** The filter chips over the cards: All, No pass, Ends soon, Waiting for approval (when any), Parking pass. */
export function nowChips(counts) {
  const c = counts || { all: 0, none: 0, soon: 0, wait: 0, pass: 0 };
  const label = { all: 'All', none: 'No pass', soon: 'Ends soon', wait: 'Waiting for approval', pass: 'Parking pass' };
  return ['all', 'none', 'soon', 'wait', 'pass']
    .filter(k => k !== 'wait' || c.wait > 0)
    .map(k => ({ key: k, label: label[k], count: c[k] ?? 0 }));
}

// ── Needs attention ──────────────────────────────────────────

/** Rank (lower first) and dot colour of each kind of row. */
export const ATTENTION_KINDS = Object.freeze({
  boot: { rank: 0, tone: 'boot' },
  nopass: { rank: 1, tone: 'red' },
  stuck: { rank: 2, tone: 'red' },
  tow: { rank: 3, tone: 'red' },
  registration: { rank: 4, tone: 'blue' },
  soon: { rank: 5, tone: 'amber' },
  review: { rank: 6, tone: 'blue' },
  hold: { rank: 7, tone: 'gray' },
  photo: { rank: 8, tone: 'gray' },
});

/** The plate-event statuses held for a person before anything is enforced (the old "Needs Review"). */
export const REVIEW_STATUSES = Object.freeze(['low_confidence', 'review_needed', 'camera_suspended', 'overstay']);

/** The plate events a person should look at, newest first (the page's `events`). */
export function reviewEvents(events) {
  return (Array.isArray(events) ? events : [])
    .filter(e => e && REVIEW_STATUSES.includes(e.match_status))
    .sort((a, b) => (ms(b.created_at) ?? 0) - (ms(a.created_at) ?? 0));
}

/**
 * One plate to check per plate: its newest read, newest first, every plate
 * (no cap). "Needs attention", the More count and the place's list all use
 * this one set, so a row never opens a list that leaves its plate out.
 */
export function reviewPlates(events) {
  const seen = new Set();
  return reviewEvents(events).filter((e) => {
    const k = plateKey(e.plate_text);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The tow notices not sent, one per plate (its newest), newest first, every plate. Same rule as reviewPlates. */
export function stuckPlates(stuck) {
  const seen = new Set();
  return (Array.isArray(stuck) ? stuck : [])
    .filter(Boolean)
    .sort((a, b) => (ms(b.created_at) ?? 0) - (ms(a.created_at) ?? 0))
    .filter((v) => {
      const k = plateKey(v.plate_text);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

/** "Low confidence" and the like, said without the word camera. */
export function reviewLabel(status) {
  switch (status) {
    case 'low_confidence': return 'Unclear read';
    case 'review_needed': return 'Ambiguous match';
    case 'camera_suspended': return 'Held for review';
    case 'overstay': return 'Overstay';
    default: return str(status).replace(/_/g, ' ') || 'To check';
  }
}

const row = (kind, o) => ({ kind, tone: ATTENTION_KINDS[kind].tone, rank: ATTENTION_KINDS[kind].rank, ...o });

function noPassPhrase(car) {
  const here = spanPhrase(car?.minutes_here);
  let why = 'no parking pass';
  if (isDispatched(car)) why = 'our boot team was sent';
  else if (!car?.pass && registerMinutesLeft(car) > 0) why = `no parking pass · ${registerMinutesLeft(car)} m to register`;
  else if (car?.pass) why = 'parking pass ended';
  return here ? `${why} · here ${here}` : why;
}

function passEndPhrase(pass, now) {
  const until = ms(pass?.until ?? pass?.valid_until);
  if (until !== null) return `pass ends ${fmtETClock(until)}`;
  const left = passMinutesLeft(pass, now);
  return left === null ? 'pass ends soon' : `pass ends ${fmtETClock(now + left * 60000)}`;
}

/**
 * Everything on this property that needs a person, merged into one list, most
 * urgent first. Each source may be null (not loaded, or not this role's): it
 * then adds nothing, and never a guessed row.
 *
 * @param {object} p
 * @param {Array|null} [p.boots]    pending boot requests (`GET /boot-approvals?status=pending`)
 * @param {Array|null} [p.cars]     presence `on_property` rows
 * @param {Array|null} [p.permits]  approval-queue rows (`queueRows(getPermits())`)
 * @param {Array|null} [p.requests] open requests (`GET /apartment/requests?view=active`)
 * @param {Array|null} [p.stuck]    tow notices whose dispatch failed (`alpr_violations` `dispatch_failed`)
 * @param {Array|null} [p.events]   recent plate events (the "reads to check" come from these)
 * @param {boolean} [p.bootsTab]    whether the Boots tab exists for this login (a boot request opens it)
 * @param {number} [p.now]
 * @returns {Array<{key, kind, tone, rank, plate, text, action, target}>}
 */
export function buildAttention({ boots = null, cars = null, permits = null, requests = null, stuck = null, events = null, bootsTab = false, now = Date.now() } = {}) {
  const out = [];
  const bootPlates = new Set();

  for (const b of Array.isArray(boots) ? boots : []) {
    if (!b || b.status !== 'pending' || isPastDeadline(b, now)) continue;
    bootPlates.add(plateKey(b.plate));
    const t = ms(b.expires_at);
    out.push(row('boot', {
      key: `boot:${b.id}`, plate: str(b.plate), at: t,
      text: t !== null ? `boot request waiting · expires ${fmtETClock(t)}` : 'boot request waiting',
      action: bootsTab ? 'Open Boots' : 'See the car',
      target: bootsTab ? { nav: 'enforcement' } : { view: 'now', sub: 'cards', filter: 'none', q: str(b.plate) },
    }));
  }

  // An active hold (the office's do-not-tow request) covers the car, as it
  // does on Lot status and in the plate check: such a car is listed once, as
  // its hold, never as a red "no parking pass" row. A hold whose end time has
  // passed covers nothing.
  const holdPlates = new Set();
  for (const r of Array.isArray(requests) ? requests : []) {
    if (!r || r.kind !== 'hold' || (r.status && r.status !== 'active')) continue;
    const until = ms(r.expires_at);
    if (until !== null && until <= now) continue;
    const k = plateKey(r.plate ?? r.plate_text);
    if (k) holdPlates.add(k);
  }

  const groups = groupCars(Array.isArray(cars) ? cars : [], now);
  for (const c of groups.none) {
    const k = plateKey(c.plate);
    if (bootPlates.has(k) || holdPlates.has(k)) continue;
    out.push(row('nopass', {
      key: `car:${c.session_id ?? ''}:${c.plate ?? ''}`, plate: str(c.plate), at: -(Number(c.minutes_here) || 0),
      text: noPassPhrase(c), action: 'See the car',
      target: { view: 'now', sub: 'cards', filter: 'none', q: str(c.plate) },
    }));
  }
  for (const c of groups.soon) {
    out.push(row('soon', {
      key: `soon:${c.session_id ?? ''}:${c.plate ?? ''}`, plate: str(c.plate), at: passMinutesLeft(c.pass, now) ?? 0,
      text: passEndPhrase(c.pass, now), action: 'See the car',
      target: { view: 'now', sub: 'cards', filter: 'soon', q: str(c.plate) },
    }));
  }

  for (const v of stuckPlates(stuck)) {
    out.push(row('stuck', {
      key: `stuck:${v.id}`, plate: str(v.plate_text), at: ms(v.created_at),
      text: 'tow notice not sent to the tow company', action: 'Open', target: { view: 'stuck' },
    }));
  }

  for (const r of Array.isArray(requests) ? requests : []) {
    if (!r || (r.status && r.status !== 'active')) continue;
    const kind = r.kind === 'tow' ? 'tow' : r.kind === 'hold' ? 'hold' : r.kind === 'photo' ? 'photo' : null;
    if (!kind) continue;
    const created = ms(r.created_at);
    const until = ms(r.expires_at);
    const text = kind === 'tow'
      ? `tow requested${created !== null ? ` ${fmtETClock(created)}` : ''}`
      : kind === 'hold'
        ? `on hold${until !== null ? ` until ${fmtETClock(until)}` : ''}`
        : `photo requested${created !== null ? ` ${fmtETClock(created)}` : ''}`;
    out.push(row(kind, {
      key: `req:${r.id}`, plate: str(r.plate ?? r.plate_text), at: created,
      text: r.ref ? `${text} · ${r.ref}` : text, action: 'Open request',
      target: { view: 'requests', request: r.id },
    }));
  }

  const waiting = (Array.isArray(permits) ? permits : [])
    .filter(p => p && segmentOf(p, now) === 'pending')
    .sort((a, b) => (ms(a.created_at) ?? 0) - (ms(b.created_at) ?? 0));
  for (const p of waiting) {
    const unit = unitText(p);
    out.push(row('registration', {
      key: `reg:${p.key ?? p.id}`, plate: str(p.plate_text), at: ms(p.created_at),
      text: ['waiting for approval', unit && `Unit ${unit}`].filter(Boolean).join(' · '),
      action: 'Review', target: { view: 'passes', segment: 'pending', q: str(p.plate_text) },
    }));
  }

  for (const e of reviewPlates(events)) {
    const t = ms(e.created_at);
    out.push(row('review', {
      key: `review:${e.id}`, plate: str(e.plate_text), at: -(t ?? 0),
      text: `${reviewLabel(e.match_status).toLowerCase()}${t !== null ? ` · seen ${fmtETClock(t)}` : ''}`,
      action: 'Check', target: { view: 'review' },
    }));
  }

  return out.sort((a, b) => (a.rank - b.rank) || ((a.at ?? 0) - (b.at ?? 0)) || a.key.localeCompare(b.key));
}

/** How many rows show before "See all N". */
export const ATTENTION_PREVIEW = 4;

/** The rows to draw, and the "See all N" label (null when nothing is hidden). */
export function attentionShown(rows, expanded = false, limit = ATTENTION_PREVIEW) {
  const list = Array.isArray(rows) ? rows : [];
  if (expanded || list.length <= limit) return { rows: list, more: null };
  return { rows: list.slice(0, limit), more: `See all ${list.length}` };
}

// ── History ──────────────────────────────────────────────────

const ET_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const ET_SHORT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' });

/** "Today 3:31 PM", "Yesterday 9:00 PM", "Mon Nov 23 9:00 AM" (Charlotte time). */
export function whenLabel(at, now = Date.now()) {
  const t = ms(at);
  if (t === null) return '';
  const day = ET_DAY.format(new Date(t));
  const clock = fmtETClock(t);
  if (day === ET_DAY.format(new Date(now))) return `Today ${clock}`;
  if (day === ET_DAY.format(new Date(now - 86400000))) return `Yesterday ${clock}`;
  return `${ET_SHORT.format(new Date(t)).replace(',', '')} ${clock}`;
}

const COVERED = new Set(['matched', 'resident', 'visitor_pass', 'self_registered', 'visitor_pass_fuzzy']);
const UNCOVERED = new Set(['unmatched', 'grace_window', 'pending', 'overstay']);

function cameIn(status) {
  if (COVERED.has(status)) return 'Came in, parking pass';
  if (UNCOVERED.has(status)) return 'Came in, no parking pass';
  if (status === 'partner_truck') return 'Tow truck came in';
  return 'Came in';
}

/**
 * What happened at the property, newest first: cars coming and going (the
 * page's recent plate events, one line per visit and direction), parking
 * passes sent, approved, denied and ended (the approval queue), and requests
 * placed. Never a camera, a name or a fee.
 */
export function buildHistory({ events = null, permits = null, requests = null, now = Date.now(), limit = 60 } = {}) {
  const out = [];
  const seen = new Set();
  const sorted = (Array.isArray(events) ? events : [])
    .filter(e => e && e.match_status !== 'dedup_suppressed' && ms(e.created_at) !== null)
    .sort((a, b) => ms(a.created_at) - ms(b.created_at));
  for (const e of sorted) {
    const dir = e.event_type === 'exit' ? 'exit' : 'entry';
    const plate = str(e.plate_text);
    if (!plate) continue;
    // One line per visit and direction: a burst of frames of one car is one line.
    const visit = e.session_id || `${plateKey(plate)}:${Math.floor(ms(e.created_at) / (10 * 60000))}`;
    const k = `${visit}:${dir}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ key: `ev:${e.id}`, at: ms(e.created_at), plate, what: dir === 'exit' ? 'Left' : cameIn(e.match_status) });
  }

  for (const p of Array.isArray(permits) ? permits : []) {
    if (!p) continue;
    const plate = str(p.plate_text);
    const unit = unitText(p);
    const kindWord = isLongTerm(p) ? 'Long-term parking pass' : 'Parking pass';
    const sent = ms(p.created_at);
    if (sent !== null) out.push({ key: `p:${p.key ?? p.id}:sent`, at: sent, plate, what: `${kindWord} sent for approval${unit ? ` (Unit ${unit})` : ''}` });
    const seg = segmentOf(p, now);
    const reviewed = ms(p.reviewed_at);
    if (seg === 'approved' && reviewed !== null) out.push({ key: `p:${p.key ?? p.id}:ok`, at: reviewed, plate, what: `${kindWord} approved` });
    if (seg === 'denied' && reviewed !== null) out.push({ key: `p:${p.key ?? p.id}:no`, at: reviewed, plate, what: `${kindWord} denied` });
    if (seg === 'history') {
      const left = leftServiceMs(p);
      if (left !== null && left <= now) out.push({ key: `p:${p.key ?? p.id}:end`, at: left, plate, what: `${kindWord} ended` });
    }
  }

  for (const r of Array.isArray(requests) ? requests : []) {
    if (!r) continue;
    const at = ms(r.created_at);
    if (at === null) continue;
    const what = r.kind === 'tow' ? 'Tow requested' : r.kind === 'hold' ? 'Put on hold' : r.kind === 'photo' ? 'Photo requested' : '';
    if (!what) continue;
    out.push({ key: `r:${r.id}`, at, plate: str(r.plate ?? r.plate_text), what: r.ref ? `${what} · ${r.ref}` : what });
  }

  return out
    .filter(h => h.at <= now + 60000)
    .sort((a, b) => (b.at - a.at) || a.key.localeCompare(b.key))
    .slice(0, limit)
    .map(h => ({ ...h, when: whenLabel(h.at, now) }));
}

// ── The phone's bottom navigation ────────────────────────────

/**
 * Properties · Requests · Boots · Account, each mapped to a place that exists
 * for this login, and left out when it does not.
 *   Properties  the property list (`onBack`); left out when there is none to go back to
 *   Requests    the app's Requests tab for a login that has one (the tow company): it carries
 *               that tab's badge, counted across every property with the confirm cards and
 *               join requests, so it opens the list that count is of. Otherwise this
 *               property's Requests (More › Requests holds it for both roles either way).
 *   Boots       the app's Enforcement tab, only for the logins that have it
 *   Parking problems  the app's Parking problems tab (with its badge), for the logins that have it
 *   Account     the app's Account tab
 * `current` is the page's place ('requests' on this property's Requests); Requests is lit
 * there only when it is the item that opens it.
 */
export function bottomNavItems({ canGoBack = false, appTabs = [], current = null } = {}) {
  const tabs = new Set(Array.isArray(appTabs) ? appTabs : []);
  const appRequests = tabs.has('requests');
  const items = [];
  if (canGoBack) items.push({ id: 'properties', label: 'Properties', to: { back: true } });
  items.push({ id: 'requests', label: 'Requests', to: appRequests ? { nav: 'requests' } : { view: 'requests' } });
  if (tabs.has('enforcement')) items.push({ id: 'boots', label: 'Boots', to: { nav: 'enforcement' } });
  if (tabs.has('problems')) items.push({ id: 'problems', label: 'Parking problems', to: { nav: 'problems' } });
  if (tabs.has('account')) items.push({ id: 'account', label: 'Account', to: { nav: 'account' } });
  const lit = !current || (current === 'requests' && appRequests) ? 'properties' : current;
  return items.map(i => ({ ...i, current: i.id === lit }));
}

/**
 * What the app's Requests badge counts in one property's active list (lib/partnerRequests.js
 * countActionable: the live tows and photos, never the holds), as one string. The page hands
 * the app a change whenever it differs from the last list's, so the badge follows a write
 * made on this property's Requests at once, as it does on the app's own Requests.
 */
export function requestsBadgeKey(items) {
  return (Array.isArray(items) ? items : [])
    .filter(r => r && (r.kind === 'tow' || r.kind === 'photo') && (!r.status || r.status === 'active'))
    .map(r => String(r.id))
    .sort()
    .join(',');
}

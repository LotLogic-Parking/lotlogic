// ── The picked car's panel, in words (spec 2026-12-02 §4) ─────
//
// The same panel on Today and On Property (owner R3: "the car panel is
// identical on both tabs"): one status line for rows and cards, the sentence
// under the plate, "What happened" (newest first, each row with its part of
// the day and its time), the earlier visits, and "What you can do". Pure: the
// car (carIdentity.toCar), the property's boot requests, its open requests and
// the plate's `/apartment/passes/timeline` events in; words out.
// `scripts/carStory.test.mjs` covers it.
//
// Never shown (owner rules 2026-12-02): a camera's name (a timeline's
// `entered` / `exited` detail says "seen entering · <camera>"; the rows are
// written from the event's kind instead), plate checks (`check`, LotLogic's
// and the tow company's noise), money. Status is always words, no steppers.

import { carKind, passMinutesLeft } from './officeCars.js';
import { isDispatched, registerMinutesLeft } from './passes.js';
import { normalizePlate, fmtETClock } from './holdTime.js';
import { isHumanRef } from './visitHistory.js';
import { isPastDeadline, reasonLabel } from './bootRequests.js';
import { words } from './carIdentity.js';
import { durText, etMinutes, etYmd, periodOf, periodParts, shortDay, toMs, untilText, addDays } from './dayParts.js';

/** `/apartment/passes/timeline` returns at most this many events. */
export const TIMELINE_CAP = 50;

const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => String(v ?? '').trim();
const samePlate = (a, b) => !!normalizePlate(a) && normalizePlate(a) === normalizePlate(b);
const lotlogicOf = (audience) => audience === 'lotlogic';

/** The boot request waiting on this car (pending, deadline not passed), or null. */
export function pendingBootFor(car, boots, now = Date.now()) {
  return list(boots).find(r => r?.status === 'pending' && samePlate(r.plate, car?.plate) && !isPastDeadline(r, now)) || null;
}

/** Every boot request about this car since it came in, newest first. */
export function bootsFor(car, boots) {
  const since = Number.isFinite(car?.enteredAt) ? car.enteredAt : -Infinity;
  return list(boots)
    .filter(r => r && samePlate(r.plate, car?.plate) && (toMs(r.requested_at) ?? 0) >= since)
    .sort((a, b) => (toMs(b.requested_at) ?? 0) - (toMs(a.requested_at) ?? 0));
}

/**
 * The open requests (`/apartment/requests` view=active) for this car, by
 * kind: `{hold, tow, photo}`. A hold past its `expires_at` is over even while
 * the server still lists it (its sweep runs every few minutes).
 */
export function openRequestsFor(car, requests, now = Date.now()) {
  const over = (r) => r.kind === 'hold' && (toMs(r.expires_at) ?? Infinity) <= now;
  const mine = list(requests).filter(r => r && samePlate(r.plate ?? r.normalized_plate ?? r.plate_text, car?.plate) && !over(r));
  const pick = (kind) => mine.filter(r => r.kind === kind).sort((a, b) => (toMs(b.created_at) ?? 0) - (toMs(a.created_at) ?? 0))[0] || null;
  return { hold: pick('hold'), tow: pick('tow'), photo: pick('photo') };
}

/** "Enforce" / "Do not enforce" for an answered boot request; '' while it waits. */
export function answerWord(status) {
  if (status === 'approved') return 'Enforce';
  if (status === 'denied') return 'Do not enforce';
  return '';
}

/**
 * The one status line under a car, first match wins (spec §4.2). `tab`:
 * 'today' or 'here'. `{text, tone}`; tone 'boot' and 'soon' are pills, 'plain'
 * is a line ('' text: nothing to say, a resident on On Property).
 */
export function statusOf(car, { boots = [], requests = [], now = Date.now(), tab = 'today', audience = 'office' } = {}) {
  const lotlogic = lotlogicOf(audience);
  const plain = (text) => ({ text, tone: 'plain' });
  const dur = durText(car?.minutes);
  if (!car?.here) return plain(Number.isFinite(car?.leftAt) ? `Left ${fmtETClock(car.leftAt)}` : 'Left');
  const open = openRequestsFor(car, requests, now);
  if (open.tow) return plain(`Tow requested at ${fmtETClock(open.tow.created_at)}`);
  const waiting = pendingBootFor(car, boots, now);
  if (waiting) return { text: `Boot request · ${lotlogic ? 'the office answers' : 'answer'} by ${fmtETClock(waiting.expires_at)}`, tone: 'boot' };
  const today = etYmd(now);
  const answered = bootsFor(car, boots).find(r => answerWord(r.status) && etYmd(r.decided_at) === today);
  if (answered) return plain(`${lotlogic ? 'The office answered' : 'You answered'}: ${answerWord(answered.status)}`);
  if (open.hold) return plain(`On hold until ${untilText(open.hold.expires_at, now)}`);
  if (car.resident) return plain(tab === 'here' ? '' : `Here ${dur}`);
  if (car.pending) return plain(lotlogic ? 'Waiting for approval' : 'Waiting for you');
  if (open.photo) return plain(tab === 'here' ? `Waiting for the photo ${lotlogic ? 'the office asked for' : 'you asked for'}` : `Photo asked for · here ${dur}`);
  const kind = carKind(car.row, now);
  if (kind === 'soon') {
    const left = passMinutesLeft(car.row?.pass, now);
    return { text: `Parking pass ends in ${durText(Math.max(0, left ?? 0))}`, tone: 'soon' };
  }
  if (car.kind === 'nopass') {
    if (!car.row?.pass && registerMinutesLeft(car.row) > 0) return plain(`${registerMinutesLeft(car.row)} m to register`);
    if (isDispatched(car.row)) return plain('Our boot team was sent');
    return plain('No boot request yet');
  }
  return plain(tab === 'here' ? 'Nothing to do' : `Here ${dur}`);
}

/** "at 5:16 PM", "yesterday at 11:16 PM", "on Mon Nov 30 at 9:40 PM". */
function atPhrase(t, now) {
  const clock = fmtETClock(t);
  const day = etYmd(t);
  if (day === etYmd(now)) return `at ${clock}`;
  if (day === addDays(etYmd(now), -1)) return `yesterday at ${clock}`;
  return `on ${shortDay(t)} at ${clock}`;
}

/**
 * The sentence under the plate: "Came in at 5:16 PM and has been here 1 h
 * 21 m without a parking pass. You asked LotLogic for a photo."
 */
export function sentence(car, { boots = [], requests = [], now = Date.now(), audience = 'office' } = {}) {
  const lotlogic = lotlogicOf(audience);
  if (!Number.isFinite(car?.enteredAt)) return '';
  const parts = [];
  if (!car.here) {
    const left = Number.isFinite(car.leftAt) ? ` and left at ${fmtETClock(car.leftAt)}` : '';
    const after = Number.isFinite(car.minutes) && left ? `, after ${durText(car.minutes)}` : '';
    parts.push(`Came in ${atPhrase(car.enteredAt, now)}${left}${after}.`);
    return parts.join(' ');
  }
  parts.push(`Came in ${atPhrase(car.enteredAt, now)} and has been here ${durText(car.minutes)}${car.kind === 'nopass' ? ' without a parking pass' : ''}.`);
  const pass = car.row?.pass;
  if (car.resident) {
    const unit = str(pass?.unit);
    if (unit) parts.push(`Registered to Unit ${unit}.`);
  } else if (car.kind === 'pass' && !car.pending && pass) {
    const until = toMs(pass.until ?? pass.valid_until);
    if (until !== null && until > now) {
      const sameDay = etYmd(until) === etYmd(now);
      parts.push(sameDay
        ? `The parking pass ends at ${fmtETClock(until)}, in ${durText(Math.floor((until - now) / 60000))}.`
        : `The parking pass ends ${untilText(until, now).replace(/^(tomorrow) /, '$1 at ')}.`);
    }
  }
  const waiting = pendingBootFor(car, boots, now);
  if (waiting) {
    parts.push(`LotLogic sent a boot request at ${fmtETClock(waiting.requested_at)} and is waiting for ${lotlogic ? "the office's" : 'your'} answer.`);
  }
  const open = openRequestsFor(car, requests, now);
  const by = (r) => (r?.created_by?.type === 'owner' ? (lotlogic ? 'The office' : 'You') : 'LotLogic');
  if (open.hold) parts.push(`On hold until ${untilText(open.hold.expires_at, now)}.`);
  if (open.photo) parts.push(`${by(open.photo)} asked for a photo.`);
  if (open.tow) parts.push(`${by(open.tow)} requested a tow at ${fmtETClock(open.tow.created_at)}.`);
  return parts.join(' ');
}

// Who opened a hold or a request, from the timeline's "hold H-0012 opened by Office".
const openedBy = (detail) => {
  const m = /opened by (.+)$/i.exec(str(detail));
  return m ? m[1].trim() : '';
};
const actor = (detail, lotlogic) => {
  const who = openedBy(detail).toLowerCase();
  if (who === 'office') return lotlogic ? 'The office' : 'You';
  if (who === 'the tow company') return 'The tow company';
  return 'LotLogic';
};
const requestKind = (e) => {
  const ref = str(e?.ref).toUpperCase();
  if (ref.startsWith('T-') || /\btow request\b/i.test(str(e?.detail))) return 'tow';
  if (ref.startsWith('P-') || /\bphoto\b/i.test(str(e?.detail))) return 'photo';
  return 'request';
};
const shortTerm = (e) => /short-term/i.test(str(e?.detail));

/** Title and detail for one timeline event, or null for an event the office does not see. */
function eventWords(e, car, { lotlogic, now }) {
  const pass = car.row?.pass;
  const unit = str(pass?.unit);
  const ref = isHumanRef(e.ref) ? str(e.ref) : '';
  const isShort = shortTerm(e);
  const office = lotlogic ? 'The office' : 'You';
  switch (e.kind) {
    case 'pass_filed':
      if (isShort) {
        const mine = pass && pass.kind !== 'long_term' && unit;
        const until = mine ? untilText(pass.until ?? pass.valid_until, now) : '';
        return { title: mine ? `Unit ${unit} created a parking pass` : 'A parking pass was created', detail: until ? `Until ${until}.` : '' };
      }
      return { title: 'The registration was sent in', detail: unit ? `For Unit ${unit}.` : '' };
    case 'pass_approved':
      return isShort ? { title: 'The parking pass was approved', detail: '' } : { title: `${office} approved this car's registration`, detail: '' };
    case 'pass_rejected':
      return { title: isShort ? 'The parking pass was denied' : 'The registration was denied', detail: '' };
    case 'pass_expired':
      return { title: 'The parking pass ended', detail: '' };
    case 'pass_cancelled':
      return { title: 'The parking pass was ended', detail: '' };
    case 'hold_opened':
      return { title: `${actor(e.detail, lotlogic)} placed a hold`, detail: ref };
    case 'hold_ended':
      return { title: /removed by the office/i.test(str(e.detail)) ? `${office} lifted the hold` : 'The hold ended', detail: ref };
    case 'request_opened': {
      const k = requestKind(e);
      const who = actor(e.detail, lotlogic);
      if (k === 'tow') return { title: `${who} requested a tow`, detail: ref };
      if (k === 'photo') return { title: who === 'LotLogic' ? 'LotLogic asked for a photo' : `${who} asked LotLogic for a photo`, detail: ref };
      return { title: `${who} sent a request`, detail: ref };
    }
    case 'request_resolved': {
      const k = requestKind(e);
      if (k === 'photo' && /photo sent/i.test(str(e.detail))) return { title: 'LotLogic sent the photo', detail: ref };
      const word = k === 'tow' ? 'The tow request' : k === 'photo' ? 'The photo request' : 'The request';
      const m = /\b(declined|removed by the office|expired|closed)\b/i.exec(str(e.detail));
      const verb = m ? (m[1].toLowerCase() === 'removed by the office' ? `was removed by ${lotlogic ? 'the office' : 'you'}` : `was ${m[1].toLowerCase()}`) : 'was closed';
      return { title: `${word} ${verb}`, detail: ref };
    }
    case 'towed':
      return { title: 'Towed', detail: ref };
    default:
      // check (plate checks), pass_exited (the camera's exit already says it),
      // entered / exited (written from the session below, never from `detail`).
      return null;
  }
}

/**
 * "What happened", newest first. Each row: `{key, kind: 'later'|'now'|'event',
 * at, period, time, icon, night, title, detail, glyph}`. `events` is the
 * plate's timeline; `boots` the property's boot requests (all statuses).
 * Rows are this visit's: since the car came in (its parking pass's own
 * events from when it was created).
 */
export function storyRows(car, { events = [], boots = [], now = Date.now(), audience = 'office' } = {}) {
  const lotlogic = lotlogicOf(audience);
  const rows = [];
  if (!car || !Number.isFinite(car.enteredAt)) return rows;
  const pass = car.row?.pass;
  const passFrom = toMs(pass?.created_at) ?? car.enteredAt;
  const since = Math.min(car.enteredAt, passFrom);
  const add = (at, title, detail = '', extra = {}) => {
    const p = periodParts(at, now);
    if (!p) return;
    rows.push({ key: `${extra.kind || 'event'}:${at}:${rows.length}`, kind: 'event', at, period: p.period, time: p.time, icon: p.icon, night: p.night, title, detail, glyph: '', ...extra });
  };

  if (car.here && !car.resident && car.kind === 'pass' && !car.pending) {
    const until = toMs(pass?.until ?? pass?.valid_until);
    if (until !== null && until > now && etYmd(until) === etYmd(now)) {
      const p = periodParts(until, now);
      rows.push({ key: `later:${until}`, kind: 'later', at: until, period: periodOf(etMinutes(until, now))?.key === 'evening' ? 'Tonight' : 'Later today', time: p.time, icon: p.icon, night: p.night, title: 'Still to come: the parking pass ends', detail: `In ${durText(Math.floor((until - now) / 60000))}.`, glyph: '' });
    }
  }
  if (car.here) {
    const waiting = pendingBootFor(car, boots, now);
    let detail = '';
    if (waiting) detail = lotlogic ? 'Waiting for the office to answer the boot request.' : 'Waiting for your answer on the boot request.';
    else if (car.kind === 'pass' && !car.pending && pass?.kind !== 'long_term') {
      const left = passMinutesLeft(pass, now);
      if (Number.isFinite(left) && left > 0) detail = `The parking pass ends in ${durText(left)}.`;
    }
    rows.push({ key: `now:${now}`, kind: 'now', at: now, period: 'Now', time: fmtETClock(now), icon: '', night: false, title: `Still here · ${durText(car.minutes)}`, detail, glyph: '' });
  }

  let sawEntry = false;
  for (const e of list(events)) {
    const at = toMs(e?.at);
    if (at === null) continue;
    if (e.kind === 'entered' || e.kind === 'exited') {
      if (car.row?.session_id == null || str(e.ref) !== str(car.row.session_id)) continue;
      if (e.kind === 'entered') { sawEntry = true; add(at, `Came in · ${car.who}`, '', { glyph: car.glyph, kind: 'arrival' }); }
      else add(at, 'Left', Number.isFinite(car.minutes) ? `Here ${durText(car.minutes)}.` : '', { kind: 'left' });
      continue;
    }
    if (typeof e?.kind !== 'string' || !e.kind) continue;
    const isPassEvent = e.kind.startsWith('pass_');
    if (at < (isPassEvent ? since : car.enteredAt)) continue;
    if (car.leftAt && at > car.leftAt + 60000 && !isPassEvent) continue;
    const w = eventWords(e, car, { lotlogic, now });
    if (w) add(at, w.title, w.detail);
  }
  if (!sawEntry) add(car.enteredAt, `Came in · ${car.who}`, '', { glyph: car.glyph, kind: 'arrival' });
  if (!car.here && Number.isFinite(car.leftAt) && !rows.some(r => r.kind === 'left')) {
    add(car.leftAt, 'Left', Number.isFinite(car.minutes) ? `Here ${durText(car.minutes)}.` : '', { kind: 'left' });
  }

  for (const r of bootsFor(car, boots)) {
    const req = toMs(r.requested_at);
    const reason = reasonLabel(r);
    const note = str(r.notes);
    const quote = `“${reason}${note ? ` · ${note}` : ''}”`;
    if (req !== null) {
      const deadline = r.status === 'pending' && !isPastDeadline(r, now) ? ` Answer needed by ${fmtETClock(r.expires_at)}.` : '';
      add(req, 'LotLogic sent a boot request', `${quote}${deadline}`, { kind: 'boot' });
    }
    const word = answerWord(r.status);
    const decided = toMs(r.decided_at);
    if (word && decided !== null) {
      const dn = str(r.decision_note);
      const via = r.decided_via === 'email' ? ' by email' : '';
      add(decided, `${lotlogic ? 'The office answered' : 'You answered'}${via}: ${word}`, dn ? `${lotlogic ? 'Note' : 'Your note'}: “${dn}”` : (word === 'Enforce' ? 'LotLogic boots this car.' : 'The car is left alone.'), { kind: 'answer' });
    } else if (r.status === 'expired' || (r.status === 'pending' && isPastDeadline(r, now))) {
      const exp = toMs(r.expires_at);
      if (exp !== null) add(exp, 'No answer by the deadline', 'The car was not booted.', { kind: 'answer' });
    } else if (r.status === 'cancelled') {
      add(toMs(r.decided_at) ?? req ?? now, 'The boot request was closed', 'The car has a parking pass now or has left.', { kind: 'answer' });
    }
  }

  const order = { later: 0, now: 1 };
  return rows.sort((a, b) => {
    const oa = order[a.kind] ?? 2;
    const ob = order[b.kind] ?? 2;
    if (oa !== ob) return oa - ob;
    return b.at - a.at;
  });
}

/**
 * The car's earlier visits (other camera sessions before this one), newest
 * first: `{key, at, period, time, icon, night, title, detail}`. `firstTime`
 * is only claimed when the timeline was not cut at its 50-event cap (GAP §4.4).
 */
export function earlierVisits(car, events, now = Date.now()) {
  const W = words();
  const evs = list(events);
  const mine = str(car?.row?.session_id);
  const exits = new Map();
  for (const e of evs) if (e?.kind === 'exited' && e.ref && !exits.has(str(e.ref))) exits.set(str(e.ref), e);
  const visits = [];
  for (const e of evs) {
    if (e?.kind !== 'entered' || str(e.ref) === mine) continue;
    const at = toMs(e.at);
    if (at === null || (Number.isFinite(car?.enteredAt) && at >= car.enteredAt)) continue;
    const out = exits.get(str(e.ref));
    const outAt = out ? toMs(out.at) : null;
    const p = periodParts(at, now);
    const leftWords = outAt === null ? 'Leaving was not seen' : `Left ${etYmd(outAt) === etYmd(at) ? fmtETClock(outAt) : `${shortDay(outAt)}, ${fmtETClock(outAt)}`}`;
    visits.push({
      key: `visit:${e.ref}:${at}`, at, period: p.period, time: p.time, icon: p.icon, night: p.night,
      title: `Earlier visit · ${car?.resident ? 'Resident' : W.one}`,
      detail: leftWords,
    });
  }
  visits.sort((a, b) => b.at - a.at);
  return { visits, firstTime: visits.length === 0 && evs.length < TIMELINE_CAP };
}

/** "No earlier visits. First time at this property." (only when the timeline is complete). */
export function firstTimeText(car) {
  return car?.resident ? 'No earlier visits.' : 'No earlier visits. First time at this property.';
}

/** "Show 2 earlier visits" / "Hide earlier visits". */
export function earlierLabel(n, open) {
  if (open) return 'Hide earlier visits';
  return n === 1 ? 'Show 1 earlier visit' : `Show ${n} earlier visits`;
}

/** What the actions say: the label and one line under it. */
export function actionCopy(id, { towName = '' } = {}) {
  const tow = String(towName || '').trim() || 'the tow company';
  const copy = {
    photo: { label: 'Ask for a photo', line: 'LotLogic sends you a new photo of the car.' },
    hold: { label: 'Hold this car', line: 'LotLogic will not boot or tow it until you lift the hold.' },
    tow: { label: 'Request a tow', line: `LotLogic asks ${tow} to take the car away.` },
    extend: { label: 'Extend the parking pass', line: 'Add more time before it ends.' },
    end: { label: 'End the parking pass', line: 'The car must leave or register again.' },
    reg: { label: 'See registration', line: 'The car’s unit, documents and contact.' },
    remove: { label: 'Remove from the unit', line: 'Use this when the car no longer belongs to the unit.' },
    open: { label: 'Open in Registrations', line: 'Approve or deny it where the registrations are.' },
    give: { label: 'Give a parking pass', line: 'As a Resident or a Visitor, starting now.' },
    edit: { label: 'Edit the parking pass', line: 'Change the plate, the car, the name, the unit or the contact.' },
    vehicle: { label: 'Add another vehicle', line: 'A parking pass for one more car at the same unit.' },
    restore: { label: 'Restore the parking pass', line: 'Bring back the parking pass that was removed or ended.' },
  };
  return copy[id] || null;
}

/**
 * The actions for a car, in order (spec §4.5), only those that exist and the
 * viewer may use. `caps`: `{canRequest}` (hold / tow / photo: admin or
 * manager), `{canManage}` (give / edit / add a vehicle / extend / end /
 * remove / restore: the office's full control over a pass, owner 2026-12-03),
 * `{hasPermitsRow}` (every sheet but Give needs the registration's row),
 * `{canOpenPass}`, `{canRestore}` (the car's last pass was removed or ended
 * and can come back).
 */
export function actionsFor(car, { canRequest = false, canManage = false, hasPermitsRow = false, canOpenPass = false, canRestore = false } = {}) {
  if (!car || !car.here) return [];
  const ids = [];
  const req = (...xs) => { if (canRequest) ids.push(...xs); };
  const manage = canManage && hasPermitsRow;
  if (car.resident) {
    if (hasPermitsRow || canOpenPass) ids.push('reg');
    if (manage) ids.push('edit');
    if (manage && !car.pending) ids.push('vehicle');
    req('hold', 'tow');
    if (manage && !car.pending) ids.push('remove');
    return ids;
  }
  if (car.kind === 'pass' && car.pending) {
    if (manage) ids.push('edit');
    req('hold', 'tow');
    if (canOpenPass) ids.push('open');
    return ids;
  }
  if (car.kind === 'pass') {
    const status = car.row?.pass?.status;
    if (manage && (status === 'active' || status === 'approved')) ids.push('extend', 'edit', 'end');
    req('hold', 'tow');
    return ids;
  }
  if (canManage) ids.push('give');
  if (manage && canRestore) ids.push('restore');
  req('photo', 'hold', 'tow');
  return ids;
}

/** "This visitor left at 3:10 PM. There is nothing to do." */
export function noActionsText(car) {
  const W = words();
  const at = Number.isFinite(car?.leftAt) ? ` at ${fmtETClock(car.leftAt)}` : '';
  if (!car?.here) return car?.resident ? `This car left${at}.` : `This ${W.low} left${at}. There is nothing to do.`;
  return 'There is nothing for you to do here.';
}

/** The words after a boot answer, by what the server says now (lib/bootRequests decisionOutcome, reworded). */
export function bootAnswerOutcome(decision, request, { audience = 'office' } = {}) {
  const lotlogic = lotlogicOf(audience);
  const asked = decision === 'approve' ? 'approved' : 'denied';
  const status = request?.status;
  const plate = str(request?.plate) || 'The car';
  const you = lotlogic ? 'The office answered' : 'You answered';
  if (!status || status === asked) {
    return decision === 'approve' ? `${you}: Enforce. LotLogic boots this car.` : `${you}: Do not enforce. The car is left alone.`;
  }
  if (status === 'cancelled') return `Not booted: ${plate} has a parking pass now or has left, so the request was closed.`;
  if (status === 'expired') return `This request had already expired. ${plate} will not be booted.`;
  const via = request?.decided_via === 'email' ? ' by email' : '';
  if (status === 'approved') return `Already answered${via}: Enforce. LotLogic boots this car.`;
  if (status === 'denied') return `Already answered${via}: Do not enforce. The car is left alone.`;
  return `${you}.`;
}

/** "Boot request · LotLogic sent it in the afternoon, at 4:03 PM". */
export function bootSentLine(req, now = Date.now()) {
  const p = periodParts(req?.requested_at, now);
  if (!p) return 'LotLogic sent it';
  const when = { Morning: 'in the morning', Afternoon: 'in the afternoon', Evening: 'in the evening', Overnight: 'overnight' }[p.period];
  if (when) return `LotLogic sent it ${when}, at ${p.time}`;
  return `LotLogic sent it ${p.period === 'Yesterday' ? 'yesterday' : `on ${p.period}`}, at ${p.time}`;
}

/** "If you do nothing by 6:03 PM, the car is not booted." / past the deadline. */
export function bootDeadlineLine(req, now = Date.now(), { audience = 'office' } = {}) {
  if (isPastDeadline(req, now)) return 'Expired · the car will not be booted.';
  const t = toMs(req?.expires_at);
  if (t === null) return lotlogicOf(audience) ? 'The car is not booted unless the office says Enforce.' : 'The car is not booted unless you say Enforce.';
  const by = untilText(t, now);
  return lotlogicOf(audience) ? `If the office does nothing by ${by}, the car is not booted.` : `If you do nothing by ${by}, the car is not booted.`;
}

// ── Who a car is, on the office dashboard (spec 2026-12-02 §2) ──
//
// Owner, 2026-12-02 (R4): "I want it to say resident if it was a resident,
// and if it was a guest I want it to say that as well." On the leasing
// office's Today and On Property (and LotLogic's copy of them) every car says
// in words what it is, with a glyph: a house for a car registered to a unit,
// a ticket for a visitor holding a parking pass, a triangle for a visitor
// without one. The thing a visitor holds is still only a "parking pass"
// (CLAUDE.md, office-dashboard exception). One constant, VISITOR_WORD, makes
// every non-resident word, so a single edit turns them into "Guest".
//
// Pure: a `GET /apartment/passes/presence` row in, `{kind, glyph, who, …}`
// out. The covered / ended rules are officeCars.js `carKind`, not repeated.
// `scripts/carIdentity.test.mjs` covers it.

import { carKind } from './officeCars.js';
import { vehicleLine } from './permitsQueue.js';
import { etMinutes, toMs, untilText } from './dayParts.js';

/** Every word for a non-resident car is built from this one. */
export const VISITOR_WORD = 'Visitor';

/** `{one, many, low, lows}`: "Visitor", "Visitors", "visitor", "visitors". */
export function words(word = VISITOR_WORD) {
  const one = String(word || VISITOR_WORD);
  return { one, many: `${one}s`, low: one.toLowerCase(), lows: `${one.toLowerCase()}s` };
}

/** "1 visitor", "3 visitors", "No visitors" (when `none` is given for zero). */
export function countWord(n, one, many, none = null) {
  if (n === 0 && none) return none;
  return `${n} ${n === 1 ? one : many}`;
}

const str = (v) => String(v ?? '').trim();
const passOf = (row) => (row?.pass && typeof row.pass === 'object' ? row.pass : null);
const ENDED = new Set(['rejected', 'void', 'cancelled', 'revoked']);

/** Glyph for each kind. */
export const GLYPHS = Object.freeze({ res: 'house', pass: 'ticket', nopass: 'triangle' });

/**
 * `{kind, glyph, who, resident, pending}` for one car.
 * kind: 'res' (registered to a unit), 'pass' (a visitor's parking pass, also
 * one waiting for an answer) or 'nopass'. `left` (a car from recent_exits) is
 * judged by the pass it came with: one that ran out after it left is still
 * the pass it had.
 */
export function identityOf(row, now = Date.now(), { audience = 'office', left = false } = {}) {
  const W = words();
  const lotlogic = audience === 'lotlogic';
  const pass = passOf(row);
  const unit = str(pass?.unit);
  const fromUnit = unit ? ` from Unit ${unit}` : '';
  const covered = left
    ? !!pass && !ENDED.has(pass.status)
    : carKind(row, now) !== 'none';
  if (pass && covered && pass.kind === 'long_term') {
    const base = unit ? `Resident · Unit ${unit}` : 'Resident';
    const pending = pass.status === 'pending';
    const who = pending ? `${base} · registration ${lotlogic ? 'waiting for approval' : 'waiting for you'}` : base;
    return { kind: 'res', glyph: GLYPHS.res, who, resident: true, pending };
  }
  if (pass && covered) {
    if (pass.status === 'pending') {
      return { kind: 'pass', glyph: GLYPHS.pass, who: `${W.one} · Parking pass ${lotlogic ? 'waiting for approval' : 'waiting for you'}`, resident: false, pending: true };
    }
    const until = left ? '' : untilText(pass.until ?? pass.valid_until, now);
    const who = `${W.one} · Parking pass${fromUnit}${until ? ` · until ${until}` : ''}`;
    return { kind: 'pass', glyph: GLYPHS.pass, who, resident: false, pending: false };
  }
  return { kind: 'nopass', glyph: GLYPHS.nopass, who: `${W.one} · No parking pass`, resident: false, pending: false };
}

/** A stable key for a car on the office's screens: the camera session, else the plate. */
export function carKey(row) {
  return `${str(row?.session_id)}|${str(row?.plate).toUpperCase()}`;
}

/**
 * One presence row as both screens use it: `{key, plate, row, here,
 * enteredAt, leftAt, enteredMin, leftMin, minutes, kind, glyph, who,
 * resident, pending}`. `here` false for a row from `recent_exits`.
 */
export function toCar(row, now = Date.now(), { here = true, audience = 'office' } = {}) {
  const enteredAt = toMs(row?.entered_at);
  const leftAt = here ? null : toMs(row?.exited_at);
  const minutes = here
    ? (Number.isFinite(row?.minutes_here) ? row.minutes_here : (enteredAt === null ? null : Math.floor((now - enteredAt) / 60000)))
    : (Number.isFinite(row?.minutes_stayed) ? row.minutes_stayed : (enteredAt !== null && leftAt !== null ? Math.floor((leftAt - enteredAt) / 60000) : null));
  return {
    key: carKey(row),
    plate: str(row?.plate),
    row,
    here,
    enteredAt,
    leftAt,
    enteredMin: etMinutes(enteredAt, now),
    leftMin: leftAt === null ? null : etMinutes(leftAt, now),
    minutes,
    ...identityOf(row, now, { audience, left: !here }),
  };
}

/** What the car is, for the panel: "Silver Toyota Camry", from the row, the pass, or the registration. */
export function describeCar(row, permitsRow = null) {
  const own = str(row?.vehicle) || str(row?.pass?.vehicle);
  if (own) return own.charAt(0).toUpperCase() + own.slice(1);
  const p = row?.pass || {};
  const parts = [str(p.vehicle_color).toLowerCase(), str(p.vehicle_make), str(p.vehicle_model)].filter(Boolean);
  if (!parts.length && permitsRow) parts.push(str(vehicleLine(permitsRow)));
  const line = parts.join(' ');
  return line ? line.charAt(0).toUpperCase() + line.slice(1) : '';
}

// ── Check a plate before a boot goes on (Enforcement tab) ─────
//
// An agent scans a plate with the phone (or types it) and the backend answers
// whether the car is registered at the property they are standing in:
// `GET /boot-approvals/plate-check` (lotlogic-backend services/boot_plate_check.py),
// the same verdict the tow company's Lookup gives, without the holder's name
// or phone. This is the pure half of pages/enforcement/PlateCheckFlow.jsx:
// what each answer says on the card, and whether "Boot this car" is offered.
// `scripts/plateCheck.test.mjs` covers it.
//
// Tones: 'go' (green) is DO NOT BOOT, as every DO NOT TOW card is green;
// 'stop' (red) is a car nothing protects; 'amber' needs a second look.
//
// Copy rule (CLAUDE.md): only "parking pass", "the car", "the office"; never
// a fee or an amount.

import { fmtPauseTime } from './pause.js';
import { normalizePlate } from './holdTime.js';

export const PLATE_MIN = 2;
export const PLATE_MAX = 12;

const str = (v) => String(v ?? '').trim();
const join = (bits) => bits.filter(Boolean).join(' · ');

/** The plate as the backend checks it, and whether it is long enough to send. */
export const checkPlate = (raw) => normalizePlate(raw).slice(0, PLATE_MAX);
export const canCheck = ({ propertyId, plate }) => !!propertyId && checkPlate(plate).length >= PLATE_MIN;

function hoursAgo(iso, now) {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 3600000)) : null;
}

const passBits = (d) => [d.unit ? `Unit ${d.unit}` : '', d.is_temp_tag ? (d.tag_expired ? 'temp tag expired' : 'temp tag') : ''];

/**
 * `{tone, signal, reason, car, after, canBoot}` for one answer. `car` is the
 * car the parking pass names ("white Honda Civic"), shown on its own line so a
 * plate on the wrong car stands out. `canBoot` offers "Boot this car"; it is
 * never the permission itself (boot-portal decides when the boot is placed).
 */
export function checkPresentation(out, now = Date.now()) {
  const d = out?.detail || {};
  const where = str(out?.property_name) || 'this property';
  const car = str(d.vehicle);
  switch (out?.verdict) {
    case 'resident':
      return { tone: 'go', signal: 'DO NOT BOOT', reason: join(['Parking pass', ...passBits(d)]), car, canBoot: false };
    case 'guest':
      return {
        tone: 'go', signal: 'DO NOT BOOT', car, canBoot: false,
        reason: join(['Parking pass', ...passBits(d), d.hours_left != null ? `${d.hours_left}h left` : '']),
      };
    case 'pending':
      return {
        tone: 'go', signal: 'DO NOT BOOT', car, canBoot: false,
        reason: join(['Parking pass request waiting on the office', d.unit ? `Unit ${d.unit}` : '',
          d.protected_until_local ? `protected until ${d.protected_until_local}` : '']),
      };
    case 'hold':
      return {
        tone: 'go', signal: 'DO NOT BOOT', car: '', canBoot: false,
        reason: join([`Hold${d.ref ? ` ${d.ref}` : ''} by the office${d.expires_local ? ` until ${d.expires_local}` : ''}`,
          d.note ? `"${d.note}"` : '']),
      };
    case 'do_not_tow':
      return { tone: 'go', signal: 'DO NOT BOOT', car: '', canBoot: false, reason: join([`On the do-not-tow list at ${where}`, str(d.note)]) };
    case 'paused': {
      const until = fmtPauseTime(d.ends_at, now) || str(d.ends_local).replace(/ ET$/, '');
      const under = d.underlying?.verdict;
      const after = under === 'not_registered' ? 'no parking pass here'
        : under === 'expired_guest' ? 'parking pass expired'
          : under === 'tow_requested' ? 'the office asked for a tow'
            : under ? 'the car is covered' : '';
      return {
        tone: 'go', signal: 'DO NOT BOOT — PAUSED', car: '', canBoot: false,
        reason: join([`Enforcement is paused at ${where}${until ? ` until ${until}` : ''}`, str(d.reason)]),
        after: after ? `After the pause: ${after}` : '',
      };
    }
    case 'expired_guest': {
      const ago = hoursAgo(d.valid_until, now);
      return {
        tone: 'stop', signal: 'PARKING PASS EXPIRED', car, canBoot: true,
        reason: join([ago != null ? `Expired ${ago}h ago` : 'Expired', ...passBits(d)]),
      };
    }
    case 'tow_requested':
      return {
        tone: 'amber', signal: 'TOW REQUESTED', car: '', canBoot: true,
        reason: join([`The office asked for a tow${d.ref ? ` (${d.ref})` : ''}`, d.note ? `"${d.note}"` : '', 'No parking pass']),
      };
    case 'not_registered':
      return out?.strip_mall
        ? { tone: 'stop', signal: 'NOT ON THE DO-NOT-TOW LIST', car: '', canBoot: true, reason: `${where} keeps a do-not-tow list, and this plate is not on it` }
        : { tone: 'stop', signal: 'NO PARKING PASS', car: '', canBoot: true, reason: `No parking pass or hold at ${where}` };
    default:
      return { tone: 'amber', signal: "Can't read this answer", car: '', canBoot: false, reason: 'Check in LotLogic before you boot.' };
  }
}

/** The closest registered plates under an answer that found nothing: a tap checks that plate again. */
export function checkSuggestions(out) {
  const under = out?.verdict === 'paused' ? out?.detail?.underlying?.verdict : out?.verdict;
  if (under !== 'not_registered' || !Array.isArray(out?.suggestions)) return [];
  return out.suggestions.filter(s => s && checkPlate(s.plate).length >= PLATE_MIN).map(s => ({
    plate: checkPlate(s.plate),
    label: join([s.status === 'pending' ? 'Request waiting on the office' : s.active_now ? 'Parking pass' : 'Parking pass expired',
      s.unit ? `Unit ${s.unit}` : '']),
  }));
}

/** What to say when the check itself failed: never a verdict. */
export function checkErrorText(err) {
  if (!err?.status) return "Couldn't check the plate: no connection. Try again.";
  if (err.status === 404 || err.status === 403) return "You can't check plates at this property.";
  if (err.status === 422) return 'Type the whole plate, then check again.';
  return "Couldn't check the plate. Try again.";
}

/** The line under the plate once the photo is read (boot-portal read-plate `read`). */
export function scanNote(read) {
  if (!read?.plate) return "Couldn't read the plate. Type it, or scan again.";
  const car = [read.color, read.make, read.model].map(str).filter(Boolean).join(' ');
  return `Read from the photo${car ? `: ${car}` : ''}. Fix the plate if it's wrong, then check again.`;
}

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** A corrected read is at most this many characters off; further than that, the plate typed is another car's. */
export const SAME_CAR_EDITS = 2;

/**
 * What "Boot this car" hands to Boot a car (agent/logic.js placementFromCheck): the property and the checked plate,
 * and the scanned photo with its read unless the plate checked is clearly not the one in the photo (the agent
 * scanned one car and then typed another's plate): that car's plate is photographed in Boot a car instead.
 */
export function bootStart({ propertyId, plate, shot }) {
  const start = { property_id: propertyId, plate: checkPlate(plate) };
  const read = checkPlate(shot?.read?.plate);
  if (!shot?.path || (read && editDistance(read, start.plate) > SAME_CAR_EDITS)) return start;
  return { ...start, plate_photo_path: shot.path, plate_photo_preview: shot.preview || '', read: shot.read || null };
}

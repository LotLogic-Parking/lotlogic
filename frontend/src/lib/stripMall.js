// ── A strip mall's own page: its cameras, their recordings, and the boots on its lot ──
//
// Owner, 2027-01-02: "a management page for strip mall owners where they can see their
// cameras and the recordings of the cameras that record, they should also be able to see
// boots placed on those properties". A strip mall (properties.is_strip_mall) takes no
// parking passes, so its office has nothing to do on Today | On Property: it gets this
// page instead (pages/office/StripMallPage.jsx). The cameras and recordings are the
// office-cameras function's (lib/cameras.js); the boots are its GET /boots, which never
// returns a fee or an amount: office screens show no money.
// `scripts/stripMall.test.mjs` covers this file.

import { getSessionToken } from './api.js';
import { CameraError, OFFICE_CAMERAS_URL } from './cameras.js';

const ET = 'America/New_York';
const DAY = new Intl.DateTimeFormat('en-US', { timeZone: ET, weekday: 'short', month: 'short', day: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' });
const valid = (iso) => { const t = new Date(iso); return iso && !Number.isNaN(t.getTime()) ? t : null; };

/** "Sat, Jan 2" in Eastern time, or '' for no time. */
export const dayLabel = (iso) => (valid(iso) ? DAY.format(valid(iso)) : '');
/** "9:12 PM" in Eastern time, or ''. */
export const timeLabel = (iso) => (valid(iso) ? TIME.format(valid(iso)) : '');

/** Does this login get the strip mall page for this property? Only the property's own office. */
export function stripMallOffice(property, { office = false } = {}) {
  return office && property?.is_strip_mall === true;
}

const STATES = {
  on_car: { label: 'On the car', tone: 'on' },
  released: { label: 'Cleared to come off', tone: 'wait' },
  removed: { label: 'Removed', tone: 'off' },
};

/** How a boot's state reads: {label, tone}. A removed boot says when it came off. */
export function bootStatus(boot) {
  const s = STATES[boot?.state] || STATES.removed;
  if (boot?.state !== 'removed' || !valid(boot.removed_at)) return s;
  const sameDay = dayLabel(boot.removed_at) === dayLabel(boot.placed_at);
  return { ...s, label: `Removed ${sameDay ? '' : `${dayLabel(boot.removed_at)}, `}${timeLabel(boot.removed_at)}` };
}

/** "KMD4821 (NC)", or "No plate read" when the agent could not get one. */
export function bootPlate(boot) {
  if (!boot?.plate_text) return 'No plate read';
  return boot.plate_state ? `${boot.plate_text} (${boot.plate_state})` : boot.plate_text;
}

/** Boots still on a car: on it, or cleared and waiting for the agent to take it off. */
export const onCars = (boots) => (boots || []).filter(b => b.state === 'on_car' || b.state === 'released');

/** "3 boots are on cars now." */
export function bootHeadline(boots) {
  const n = onCars(boots).length;
  if (!n) return 'No boot is on a car right now.';
  return n === 1 ? '1 boot is on a car right now.' : `${n} boots are on cars right now.`;
}

/** Boots (newest first) by the Eastern day they were placed: [{day, boots}]. */
export function bootsByDay(boots) {
  const out = [];
  for (const b of boots || []) {
    const day = dayLabel(b.placed_at) || 'Date not recorded';
    if (!out.length || out[out.length - 1].day !== day) out.push({ day, boots: [] });
    out[out.length - 1].boots.push(b);
  }
  return out;
}

/** The names of the cameras these recordings came from, in the camera list's order. */
export function recordingCameras(events, cameras) {
  const ids = new Set((events || []).map(e => e.camera_id));
  return (cameras || []).filter(c => ids.has(c.id)).map(c => c.name);
}

/** The boots LotLogic placed at this property, newest first. */
export async function listBoots(propertyId) {
  let res;
  try {
    res = await fetch(`${OFFICE_CAMERAS_URL}/boots?property_id=${encodeURIComponent(propertyId)}`, {
      headers: { Authorization: `Bearer ${getSessionToken() || ''}` },
    });
  } catch {
    throw new CameraError(0, 'unreachable', "Can't load the boots right now. Try again in a minute.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.ok === false) throw new CameraError(res.status, data?.error, data?.message || "Couldn't load the boots.");
  return data?.boots || [];
}

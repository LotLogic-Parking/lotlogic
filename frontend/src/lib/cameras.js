// ── Cameras: live view + pan/tilt of the O-KAM PTZ cameras ────────────
//
// Owner, 2026-12-14: "get a ptz live view tab integrated in the enforcement portal".
// Owner, 2026-12-15: "instead of a separate tab they should be accessed via the properties
// tab, when I open its assigned property". Each camera carries its property_id (the
// runner's site list says which); admins open them from the property page's More menu,
// LotLogic's agents from their properties in the Enforcement tab.
// The cameras sit on a private cellular network only the camera runner (Railway,
// repo victorLotLogic/lotlogic-camera-runner, live_server.py) can reach. The page asks
// boot-portal for a 15-minute pass (GET /boot-portal/camera-pass: LotLogic's admins and
// agents only), then talks to the runner with it: the camera list, a live MJPEG stream
// for an <img>, and short pan/tilt moves.
//
// Over 4G the camera's Stop arrives late, so a move is one short step, not press-and-hold
// (PTZ-NOTES.md): the picture shows where it landed and the next tap corrects.
// `scripts/cameras.test.mjs` covers the pure half.

import { portal } from './enforcement.js';
import { getSessionToken } from './api.js';
import { SUPABASE_URL } from './supabase.js';

/** One tap. Small: about a sixth of the picture on 5015 Main (tested 2026-12-14). */
export const STEPS = {
  small: { label: 'Small steps', speed: 0.15, ms: 100 },
  large: { label: 'Big steps', speed: 0.3, ms: 300 },
};

const DIRS = { left: [-1, 0], right: [1, 0], up: [0, 1], down: [0, -1] };

/** The move body for a direction and step size: {x, y, ms}; x is pan (+ right), y is tilt (+ up). */
export function moveBody(dir, step = 'small') {
  const d = DIRS[dir];
  const s = STEPS[step] || STEPS.small;
  if (!d) throw new Error(`unknown direction ${dir}`);
  return { x: d[0] * s.speed, y: d[1] * s.speed, ms: s.ms };
}

/** Stop watching after this long without a tap, so a forgotten tab doesn't burn the site's data plan. */
export const WATCH_MS = 5 * 60_000;

/** A pass is refreshed two minutes before it runs out. */
export function passStale(pass, now = Date.now()) {
  if (!pass?.expires_at) return true;
  return new Date(pass.expires_at).getTime() - now < 2 * 60_000;
}

/** `n` makes each restart a new address: Safari would otherwise show the old, frozen picture. */
export function streamUrl(pass, id, n) {
  const base = `${pass.url}/cam/${encodeURIComponent(id)}/stream?t=${encodeURIComponent(pass.token)}`;
  return n == null ? base : `${base}&n=${n}`;
}

// ── Zoom: on the screen, not the lens ────────────────────────
// The O-KAM cameras list ONVIF zoom but have no zoom lens: a full-speed zoom-in for 3 s
// left the picture unchanged (5015 Main, 2026-12-15). So zoom is a scale of the picture
// on the screen; it shows the 640x360 substream bigger, softer past about 2x.
// `pan` is how far the picture is shifted, as a fraction of its width/height before
// scaling (CSS `scale(z) translate(x*100%, y*100%)`): the edge of the picture may never
// come into view, so each axis stays within ±(z-1)/(2z).

export const ZOOMS = [1, 1.5, 2, 3, 4];
export const MAX_ZOOM = ZOOMS[ZOOMS.length - 1];

export function clampZoom(z) {
  return Number.isFinite(z) ? Math.min(MAX_ZOOM, Math.max(1, z)) : 1;
}

/** The next zoom stop in (+1) or out (-1) from z. */
export function stepZoom(z, dir) {
  const cur = clampZoom(z);
  if (dir > 0) return ZOOMS.find(s => s > cur + 1e-6) ?? MAX_ZOOM;
  return [...ZOOMS].reverse().find(s => s < cur - 1e-6) ?? 1;
}

export function clampPan(pan, z) {
  const lim = (clampZoom(z) - 1) / (2 * clampZoom(z));
  const c = (v) => Math.min(lim, Math.max(-lim, Number.isFinite(v) ? v : 0)) + 0; // + 0: no -0
  return { x: c(pan?.x), y: c(pan?.y) };
}

/** A drag of (dx, dy) pixels on a picture `w` x `h` pixels on screen, zoomed z: the new pan. */
export function dragPan(pan, dx, dy, w, h, z) {
  const s = clampZoom(z);
  return clampPan({ x: (pan?.x || 0) + (w ? dx / (w * s) : 0), y: (pan?.y || 0) + (h ? dy / (h * s) : 0) }, s);
}

/** The pan that puts a spot of the picture in the middle of the screen at zoom z; fx, fy
 *  are where it is on the unzoomed picture, from -0.5 (left/top) to 0.5 (right/bottom). */
export function centerOn(fx, fy, z) {
  return clampPan({ x: -fx, y: -fy }, z);
}

/** The CSS transform for a zoom and pan. */
export function zoomTransform(z, pan) {
  const s = clampZoom(z);
  if (s === 1) return 'none';
  const p = clampPan(pan, s);
  const pct = (v) => `${Math.round(v * 10000) / 100}%`;
  return `scale(${s}) translate(${pct(p.x)}, ${pct(p.y)})`;
}

/** "2×", "1.5×": how the zoom reads on the button. */
export const zoomLabel = (z) => `${Math.round(clampZoom(z) * 10) / 10}×`;

/** The cameras at one property, in the runner's order. */
export function atProperty(cameras, propertyId) {
  return propertyId ? (cameras || []).filter(c => c.property_id === propertyId) : [];
}

// ── API ──────────────────────────────────────────────────────

export class CameraError extends Error {
  constructor(status, code, message) { super(message || code || `Error ${status}`); this.status = status; this.code = code; }
}

export const getPass = () => portal('camera-pass');

// ── A property office's own cameras (Today's camera button, e.g. "Dumpster" at Norman Lofts) ──
// Owner, 2026-12-18: the property manager gets the PTZ camera "like we do in the 5015 North Tryon
// lot", and the motion-flagged events. The office asks the office-cameras function, not boot-portal:
// its pass carries the property id and the runner shows it that property's cameras only. The SD
// card can't be read remotely (no ONVIF recording service), so the runner keeps a still of each
// motion alert instead (lotlogic-camera-runner motion.py), 30 days.

export const OFFICE_CAMERAS_URL = `${SUPABASE_URL}/functions/v1/office-cameras`;

async function office(route, propertyId, params) {
  let res;
  try {
    res = await fetch(`${OFFICE_CAMERAS_URL}/${route}?${new URLSearchParams({ property_id: propertyId, ...params })}`, {
      headers: { Authorization: `Bearer ${getSessionToken() || ''}` },
    });
  } catch {
    throw new CameraError(0, 'unreachable', "Can't reach the cameras right now. Try again in a minute.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.ok === false) throw new CameraError(res.status, data?.error, data?.message);
  return data;
}

/** A 15-minute runner pass that opens only this property's cameras. */
export const getOfficePass = (propertyId) => office('pass', propertyId);

/** This property's motion recordings, newest first, a page at a time: {events: [{at, camera_id, url, clip_url}], more}.
 *  `offset` is how many events to skip. */
export const listMotion = (propertyId, offset = 0) => office('motion', propertyId, offset ? { offset } : undefined)
  .then(r => ({ events: r.events || [], more: r.more === true }));

/** The office's cameras that pan and tilt, or [] when there are none or they can't be reached. */
export async function officeCameras(propertyId) {
  if (!propertyId) return [];
  try {
    return (await office('cameras', propertyId)).cameras || [];
  } catch {
    return [];
  }
}

/** Motion pictures by day, newest day first: [{day: 'Thu, Dec 18', events}]. Eastern time. */
export function motionByDay(events) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' });
  const out = [];
  for (const e of events || []) {
    const t = new Date(e?.at);
    if (Number.isNaN(t.getTime())) continue;
    const day = fmt.format(t);
    if (!out.length || out[out.length - 1].day !== day) out.push({ day, events: [] });
    out[out.length - 1].events.push(e);
  }
  return out;
}

async function runner(pass, path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`${pass.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${pass.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new CameraError(0, 'runner_unreachable', "Can't reach the cameras right now. Try again in a minute.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new CameraError(res.status, data?.error, data?.message);
  return data;
}

export const listCameras = (pass) => runner(pass, '/cameras').then(r => r.cameras || []);
export const moveCamera = (pass, id, dir, step) => runner(pass, `/cam/${encodeURIComponent(id)}/move`, { method: 'POST', body: moveBody(dir, step) });
export const stopCamera = (pass, id) => runner(pass, `/cam/${encodeURIComponent(id)}/stop`, { method: 'POST' });

// One pass + camera list for the whole dashboard, kept a few minutes: the property page
// and the agent's property list only ask "are there cameras here?" before showing the way in.
const LIST_MS = 5 * 60_000;
let listed = null;

/** {pass, cameras}: shared and cached; `refresh` asks again. A failure is not cached. */
export function loadCameras({ refresh = false } = {}) {
  if (!listed || refresh || Date.now() - listed.at > LIST_MS) {
    const promise = (async () => {
      const pass = await getPass();
      return { pass, cameras: await listCameras(pass) };
    })();
    listed = { at: Date.now(), promise };
    promise.catch(() => { if (listed?.promise === promise) listed = null; });
  }
  return listed.promise;
}

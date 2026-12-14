// ── Admin › Today: the owners' home ───────────────────────────────
// Talks to the admin-ops edge function with the dashboard session token. The
// function asks the backend who the token is and requires is_platform_admin, so
// the tab gate in App.jsx is not the security boundary. Every rule about what
// "needs you" lives server-side in supabase/functions/admin-ops/ops.ts; this file
// only shapes the answer for the screen. `scripts/ops.test.mjs` covers it.

import { getSessionToken } from './api.js';
import { SUPABASE_URL } from './supabase.js';

export const ADMIN_OPS_URL = `${SUPABASE_URL}/functions/v1/admin-ops`;
export const REFRESH_MS = 60_000;

export async function opsFetch(path = '', { method = 'GET', body } = {}) {
  const res = await fetch(ADMIN_OPS_URL + path, {
    method,
    headers: { Authorization: `Bearer ${getSessionToken() || ''}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.message || `Couldn't load (${res.status}).`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const list = (x) => (Array.isArray(x) ? x : []);

/** The four tiles at the top. */
export function tiles(data) {
  const props = list(data?.properties).filter((p) => p.working !== null && p.working !== undefined);
  const cams = list(data?.cameras);
  const placements = list(data?.placements);
  const officers = list(data?.officers);
  const working = props.filter((p) => p.working).length;
  const reporting = cams.filter((c) => !c.silent).length;
  const toRemove = placements.filter((p) => p.status === 'release_authorized').length;
  const booting = officers.filter((o) => o.on_cars > 0).length;
  return [
    { key: 'properties', label: 'Properties working', value: `${working} / ${props.length}`, tone: props.length && working === props.length ? 'good' : props.length ? 'bad' : 'neutral' },
    { key: 'cameras', label: 'Cameras reporting', value: `${reporting} / ${cams.length}`, tone: cams.length && reporting === cams.length ? 'good' : cams.length ? 'bad' : 'neutral' },
    { key: 'boots', label: 'Boots on cars', value: String(placements.length), tone: 'neutral', sub: `${toRemove} released, to take off` },
    { key: 'agents', label: 'Agents', value: String(officers.length), tone: 'neutral', sub: `${booting} with boots on cars` },
  ];
}

export const STATUS_LABEL = { locking: 'On the car', active: 'On the car', release_authorized: 'Released, take it off' };

/** One line under a placement's plate: where, which boot, who put it on and when it was paid. */
export function placementLine(p) {
  return [
    p?.property || 'No property',
    p?.boot_number ? `boot No. ${p.boot_number}` : '',
    p?.applied_by ? `by ${p.applied_by}` : '',
    p?.paid_at ? 'paid' : '',
  ].filter(Boolean).join(' · ');
}

/** Cameras with the silent ones first. */
export function camerasSilentFirst(cameras) {
  return [...list(cameras)].sort((a, b) => (a.silent === b.silent ? String(a.name || '').localeCompare(String(b.name || '')) : a.silent ? -1 : 1));
}

/**
 * Schematic map: properties with coordinates as squares, boots on cars (where they were placed) as dots, fitted to a w×h box.
 * Not a real map: no tiles, just relative placement.
 */
export function mapLayout(data, w = 400, h = 260, pad = 24) {
  const props = list(data?.properties).filter((p) => p.lat != null && p.lng != null).map((p) => ({ kind: 'property', id: p.id, name: p.name, lat: +p.lat, lon: +p.lng }));
  const boots = list(data?.placements).filter((b) => b.position)
    .map((b) => ({ kind: 'boot', id: b.id, name: b.plate_text, lat: +b.position.lat, lon: +b.position.lon, dot: b.dot }));
  const pts = [...props, ...boots];
  if (!pts.length) return { points: [], missing: list(data?.properties).length - props.length };
  const lats = pts.map((p) => p.lat), lons = pts.map((p) => p.lon);
  const [minLat, maxLat, minLon, maxLon] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  const spanLat = Math.max(maxLat - minLat, 0.002), spanLon = Math.max(maxLon - minLon, 0.002);
  const scale = Math.min((w - 2 * pad) / spanLon, (h - 2 * pad) / spanLat);
  const cx = (minLon + maxLon) / 2, cy = (minLat + maxLat) / 2;
  return {
    points: pts.map((p) => ({ ...p, x: Math.round(w / 2 + (p.lon - cx) * scale), y: Math.round(h / 2 - (p.lat - cy) * scale) })),
    missing: list(data?.properties).length - props.length,
  };
}

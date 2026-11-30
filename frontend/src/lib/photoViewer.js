// ── The full-screen photo viewer, pure half (2026-11-30) ──────
//
// ui/PhotoViewer.jsx shows a list of photos one at a time: arrows, swipe and
// the keyboard move through them, Esc or the close button leaves. What it
// decides without a DOM lives here; `scripts/photoViewer.test.mjs` covers it.
// A photo is `{key, url, plate, at, label?, status?: {text, tone}}`.

import { fmtETStamp } from './holdTime.js';

/** Horizontal travel (px) a swipe needs, and how much more it must be than the vertical. */
export const SWIPE_MIN_PX = 48;

/** `i` wrapped into 0 … n-1 (the last photo's "next" is the first). */
export function wrapIndex(i, n) {
  if (!Number.isInteger(n) || n <= 0) return 0;
  const k = Number.isInteger(i) ? i : 0;
  return ((k % n) + n) % n;
}

/** +1 (next), -1 (previous) or 0 for a pointer that went down at (x0, y0) and up at (x1, y1). */
export function swipeStep(x0, y0, x1, y1) {
  const dx = Number(x1) - Number(x0);
  const dy = Number(y1) - Number(y0);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return 0;
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

/** What a key does: 'next', 'prev', 'close', or null. */
export function keyAction(key) {
  if (key === 'ArrowRight') return 'next';
  if (key === 'ArrowLeft') return 'prev';
  if (key === 'Escape' || key === 'Esc') return 'close';
  return null;
}

/**
 * "Seen Sun Nov 29, 2:58 PM": when the car was seen. Never which camera
 * (dashboards don't show cameras, decision 2026-11-30); a photo someone
 * took carries its own `label` ("Photo from our boot team · …").
 */
export function captionLine(photo) {
  const label = String(photo?.label ?? '').trim();
  const when = photo?.at ? fmtETStamp(photo.at) : '';
  if (label) return [label, when].filter(Boolean).join(' · ');
  return when ? `Seen ${when}` : '';
}

/** "Photo 2 of 4", or '' for a single photo. */
export function counterText(i, n) {
  if (!Number.isInteger(n) || n <= 1) return '';
  return `Photo ${wrapIndex(i, n) + 1} of ${n}`;
}

/** The photos with a URL, de-duplicated by URL (the first one wins). */
export function cleanPhotos(photos) {
  const seen = new Set();
  const out = [];
  for (const p of Array.isArray(photos) ? photos : []) {
    const url = String(p?.url ?? '').trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ ...p, url, key: p.key ?? url });
  }
  return out;
}

/** The download name: "PNX4821-2.jpg". */
export function downloadName(photo, i) {
  const plate = String(photo?.plate ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'photo';
  return `${plate}-${(Number.isInteger(i) ? i : 0) + 1}.jpg`;
}

/** The zoom steps the + and − buttons move through. */
export const ZOOM_STEPS = Object.freeze([1, 1.5, 2, 3]);
export function nextZoom(z, dir) {
  const i = ZOOM_STEPS.indexOf(z);
  const at = i === -1 ? 0 : i;
  return ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, at + (dir > 0 ? 1 : -1)))];
}

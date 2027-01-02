// ── The live plate scanner (Check a plate) ────────────────────
//
// The phone's camera runs in the page; a frame at a time goes to boot-portal
// `scan-plate` (Plate Recognizer) until a plate is read, then the scanner locks
// on it: the frame freezes with the plate boxed, and the plate is checked
// (pages/enforcement/LiveScanner.jsx, PlateCheckFlow.jsx). This is the pure
// half: when a read is trusted, how often frames go, and when to stop asking.
// `scripts/plateScan.test.mjs` covers it.
//
// Every frame sent is one Plate Recognizer lookup, so the scanner is not left
// running: it stops after FRAME_BUDGET frames and asks for a tap to go on.

import { checkPlate, PLATE_MIN } from './plateCheck.js';

/** A read at or above this score locks at once (the cameras' PR_MIN_SCORE). */
export const LOCK_SCORE = 0.8;
/** A weaker read locks only when the next frame reads the same plate. */
export const WEAK_SCORE = 0.5;
/** The least time between two frames, ms. */
export const FRAME_GAP_MS = 900;
/** Frames sent before the scanner pauses and asks (about half a minute). */
export const FRAME_BUDGET = 20;
/** The long side of a frame sent to the reader, px, and its JPEG quality. */
export const FRAME_MAX_PX = 1024;
export const FRAME_QUALITY = 0.7;

export const newScan = () => ({ frames: 0, weak: '', locked: null });

/**
 * The scan after one frame's answer (`{read, box}` from scan-plate; null when the call failed). `locked` is
 * `{read, box}` once a plate is trusted; `paused` says the frame budget is spent.
 */
export function scanStep(scan, answer) {
  const frames = scan.frames + 1;
  const read = answer?.read || null;
  const plate = checkPlate(read?.plate);
  const score = typeof read?.score === 'number' ? read.score : 0;
  const next = { frames, weak: '', locked: null, paused: false };
  if (plate.length >= PLATE_MIN && score >= WEAK_SCORE) {
    if (score >= LOCK_SCORE || scan.weak === plate) return { ...next, locked: { read: { ...read, plate }, box: answer.box || null } };
    next.weak = plate;
  }
  next.paused = frames >= FRAME_BUDGET;
  return next;
}

/** The frame's size as sent: the long side at most FRAME_MAX_PX, never enlarged. */
export function frameSize(width, height, max = FRAME_MAX_PX) {
  const w = Number(width) || 0, h = Number(height) || 0;
  if (w <= 0 || h <= 0) return null;
  const k = Math.min(1, max / Math.max(w, h));
  return { width: Math.round(w * k), height: Math.round(h * k) };
}

/** The plate's box as CSS percentages of the frame, a little padded; null without a usable box. */
export function boxStyle(box, frame, pad = 0.015) {
  if (!box || !frame?.width || !frame?.height) return null;
  const clamp = (v) => Math.min(1, Math.max(0, v));
  const x0 = clamp(box.xmin / frame.width - pad), y0 = clamp(box.ymin / frame.height - pad);
  const x1 = clamp(box.xmax / frame.width + pad), y1 = clamp(box.ymax / frame.height + pad);
  if (!(x1 > x0 && y1 > y0)) return null;
  const pct = (v) => `${(v * 100).toFixed(2)}%`;
  return { left: pct(x0), top: pct(y0), width: pct(x1 - x0), height: pct(y1 - y0) };
}

/** Why the camera did not start, in words; the photo scan is offered under it. */
export function cameraErrorText(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'The camera is blocked for this page. Allow it in your browser settings, or scan with a photo.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found. Scan with a photo, or type the plate.';
  if (name === 'NotReadableError') return 'Another app is using the camera. Close it and try again, or scan with a photo.';
  return "The live camera isn't available here. Scan with a photo, or type the plate.";
}

/** Whether this browser can run the live scanner at all. */
export const canScanLive = (nav = globalThis.navigator) => typeof nav?.mediaDevices?.getUserMedia === 'function';

/** The line under the viewfinder. */
export function scanStatus({ state, weak }) {
  if (state === 'starting') return 'Starting the camera…';
  if (state === 'paused') return 'Scanner paused. Tap Keep scanning.';
  if (state === 'locked') return 'Plate read.';
  return weak ? `Reading ${weak}… hold steady` : 'Point the camera at the plate';
}

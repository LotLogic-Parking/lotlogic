// ── The plate box's pure half (src/ui/PlateInput.jsx) ──────────────────────
//
// What the box shows and what gets saved are two different strings: the box
// shows what was typed, in capitals ("ABC 1234"); the saved value is the
// shared normalizer's output ("ABC1234": spaces, dashes and dots out, a
// trailing state name dropped), the same one the QR registration pages use.

import { normalizePlate } from '../shared/plate.js';

/** The line under every plate box. */
export const PLATE_HINT = 'Spaces and dashes are fine, we take them out.';

/** What the box shows for what was typed: the same characters, in capitals. */
export function plateDisplay(raw) {
  return String(raw ?? '').toUpperCase();
}

/** What is saved for what was typed. */
export function plateSaved(raw) {
  return normalizePlate(raw);
}

/** The ids of the lines under the box, for its aria-describedby: error first. */
export function plateDescribedBy(id, { error, note, hint } = {}) {
  const ids = [];
  if (error) ids.push(`${id}-error`);
  else if (note) ids.push(`${id}-note`);
  if (hint) ids.push(`${id}-hint`);
  return ids.length ? ids.join(' ') : undefined;
}

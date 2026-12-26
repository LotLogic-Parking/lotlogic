// ── Where a pop-up should sit while the phone keyboard is open ──────────────
//
// iOS does not shrink the page when the on-screen keyboard opens: it shrinks
// only the *visual* viewport and may pan it. A `position: fixed` sheet stays
// pinned to the full-height layout viewport, so its bottom (the button bar)
// ends up behind the keyboard. `window.visualViewport` reports the part of the
// screen that is still visible; Sheet sizes itself to that box.
//
// Pure, so scripts/keyboardFrame.test.mjs can feed it numbers.

/**
 * The box a sheet should fill, or null when the whole layout viewport is
 * visible (no keyboard, desktop) or the page is pinch-zoomed (resizing then
 * would fight the zoom).
 *
 * @param {{height:number, offsetTop?:number, scale?:number}|null|undefined} vv window.visualViewport
 * @param {number} innerHeight window.innerHeight
 * @returns {{top:number, height:number}|null}
 */
export function keyboardFrame(vv, innerHeight) {
  if (!vv || !(vv.height > 0) || !(innerHeight > 0)) return null;
  if (vv.scale && vv.scale > 1.01) return null;
  const top = Math.max(0, Math.round(vv.offsetTop || 0));
  const height = Math.round(vv.height);
  if (top === 0 && Math.abs(innerHeight - height) < 2) return null;
  return { top, height };
}

/**
 * How far a scroll box must scroll so `el` is fully inside it, with `margin`
 * px of air: negative scrolls up, positive down, 0 when already visible.
 *
 * @param {{top:number,bottom:number}} box the scroll box's client rect
 * @param {{top:number,bottom:number}} el the focused element's client rect
 */
export function revealDelta(box, el, margin = 12) {
  if (el.top < box.top + margin) return el.top - box.top - margin;
  if (el.bottom > box.bottom - margin) {
    const down = el.bottom - box.bottom + margin;
    // A field taller than the box: show its top rather than its bottom.
    const maxDown = el.top - box.top - margin;
    return Math.max(0, Math.min(down, maxDown));
  }
  return 0;
}

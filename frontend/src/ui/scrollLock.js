// ── Body scroll lock for pop-ups ─────────────────────────────
//
// Why: on the iPhone app (an Expo WebView around /app) and in iOS Safari, a
// pop-up form drawn over a scrollable page does not stop the page itself from
// scrolling. When a text box in the pop-up takes focus and the keyboard opens,
// WebKit scrolls the document underneath to "reveal" the box: the page behind
// slides to the bottom and the form lurches with it ("when you type a plate in
// it slides you down all the way"). `overflow: hidden` on <body> is not enough
// on iOS; pinning the body with `position: fixed` at minus the current scroll
// offset is the dependable lock, and restoring that offset on release puts the
// page back exactly where it was.
//
// Locks nest: a pop-up opened from a pop-up takes a second lock, and the page
// is released only when the last one lets go. `whenScrollUnlocked(fn)` runs fn
// now if nothing is locked, else just after the final release (a microtask
// later), so code that wants to scroll the page (RequestComposer's prefill)
// never fights a lock.
//
// Pull-to-refresh: the iPhone app's WebView has the native pull-to-refresh on
// (lotlogic-app/app/web.tsx `pullToRefreshEnabled`). With the body pinned, the
// WebView's own scroll view always sits at its top while a pop-up is open, so
// a downward drag anywhere that is not a scrollable box with room to scroll
// up (a sheet's header, its footer, a short step) reaches the native refresh
// control, which reloads the page and throws away a half-filled form. While
// locked, a non-passive touchmove guard cancels any vertical drag that no box
// under the finger can take (`touchMayScroll`), so the drag never reaches the
// WebView's scroll view. Sideways drags and pinches are left alone.
//
// No React and no DOM at import time: `createScrollLock(win)` takes the window
// it works on, so scripts/scrollLock.test.mjs can drive it with a fake one.

const PROPS = ['position', 'top', 'left', 'right', 'width', 'overflow', 'paddingRight'];
const queue = typeof queueMicrotask === 'function' ? queueMicrotask : (fn) => Promise.resolve().then(fn);
const SCROLLS = /(auto|scroll|overlay)/;

/**
 * Can a drag of (dx, dy) pixels starting on `target` scroll something inside
 * the page, short of `stop` (the body)? dy > 0 is the finger moving down, which
 * scrolls a box toward its top. `overflowY(el)` gives an element's computed
 * overflow-y. A sideways drag (|dx| > |dy|) or no vertical movement is always
 * allowed: it cannot pull the page down.
 */
export function touchMayScroll(target, dx, dy, overflowY, stop) {
  if (!dy || Math.abs(dx) > Math.abs(dy)) return true;
  for (let el = target; el && el !== stop && el.nodeType === 1; el = el.parentElement) {
    if (el.scrollHeight - el.clientHeight < 1) continue;
    if (!SCROLLS.test(overflowY(el) || '')) continue;
    if (dy > 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
  }
  return false;
}

export function createScrollLock(win) {
  let depth = 0;
  let saved = null;
  let waiters = [];
  let touch = null;

  const overflowY = (el) => {
    try { return win.getComputedStyle(el).overflowY; } catch { return ''; }
  };
  function onTouchStart(e) {
    const t = e.touches && e.touches[0];
    touch = t && e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
  }
  function onTouchMove(e) {
    const t = e.touches && e.touches[0];
    if (!t || e.touches.length !== 1 || !touch) return; // a pinch: not ours
    const dx = t.clientX - touch.x;
    const dy = t.clientY - touch.y;
    touch = { x: t.clientX, y: t.clientY };
    if (e.cancelable === false) return; // a scroll already under way
    if (!touchMayScroll(e.target, dx, dy, overflowY, win.document.body)) e.preventDefault();
  }
  const START = { passive: true, capture: true };
  const MOVE = { passive: false, capture: true };

  function lock() {
    depth += 1;
    if (depth > 1) return;
    const doc = win.document;
    const body = doc.body;
    const scrollY = win.scrollY || win.pageYOffset || 0;
    const scrollX = win.scrollX || win.pageXOffset || 0;
    // The scroll bar disappears with the lock on a desktop with classic
    // scroll bars; pad by its width so the page behind does not shift.
    const gutter = Math.max(0, (win.innerWidth || 0) - ((doc.documentElement && doc.documentElement.clientWidth) || win.innerWidth || 0));
    saved = { scrollY, scrollX, style: {} };
    for (const p of PROPS) saved.style[p] = body.style[p];
    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.left = '0';
    body.style.right = '0';
    body.style.width = '100%';
    body.style.overflow = 'hidden';
    if (gutter > 0) body.style.paddingRight = `${gutter}px`;
    if (body.setAttribute) body.setAttribute('data-scroll-locked', '');
    if (doc.addEventListener) {
      doc.addEventListener('touchstart', onTouchStart, START);
      doc.addEventListener('touchmove', onTouchMove, MOVE);
    }
  }

  function unlock() {
    if (depth === 0) return;
    depth -= 1;
    if (depth > 0) return;
    const body = win.document.body;
    const { scrollY, scrollX, style } = saved;
    saved = null;
    for (const p of PROPS) body.style[p] = style[p];
    if (body.removeAttribute) body.removeAttribute('data-scroll-locked');
    const doc = win.document;
    if (doc.removeEventListener) {
      doc.removeEventListener('touchstart', onTouchStart, START);
      doc.removeEventListener('touchmove', onTouchMove, MOVE);
    }
    touch = null;
    // 'instant': a page with `scroll-behavior: smooth` would otherwise animate
    // back from the top, which reads as the very jump this lock prevents.
    try { win.scrollTo({ top: scrollY, left: scrollX, behavior: 'instant' }); }
    catch { try { win.scrollTo(scrollX, scrollY); } catch { /* no scrolling here */ } }
    const run = waiters;
    waiters = [];
    // After the current task's synchronous work: a closing dialog restores
    // focus to its opener right after it releases the lock, and a waiter that
    // focuses something must land after that, not be undone by it.
    if (run.length) {
      queue(() => { for (const fn of run) { try { fn(); } catch { /* a waiter's own problem */ } } });
    }
  }

  return {
    lock,
    unlock,
    isLocked: () => depth > 0,
    depth: () => depth,
    /** The scroll offset the page will return to, while locked; else the live one. */
    pageScrollY: () => (saved ? saved.scrollY : (win.scrollY || 0)),
    whenUnlocked(fn) {
      if (depth === 0) fn();
      else waiters.push(fn);
    },
  };
}

let shared = null;
function instance() {
  if (!shared) shared = createScrollLock(window);
  return shared;
}

export const lockScroll = () => instance().lock();
export const unlockScroll = () => instance().unlock();
export const isScrollLocked = () => (typeof window === 'undefined' ? false : instance().isLocked());
export const whenScrollUnlocked = (fn) => (typeof window === 'undefined' ? fn() : instance().whenUnlocked(fn));

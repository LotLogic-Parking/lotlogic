// Tests for frontend/src/ui/scrollLock.js — the body lock every pop-up takes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScrollLock, touchMayScroll } from '../src/ui/scrollLock.js';

function fakeWindow({ scrollY = 0, innerWidth = 390, clientWidth = 390 } = {}) {
  const attrs = new Set();
  const win = {
    scrollY, scrollX: 0, innerWidth,
    scrolls: [],
    document: {
      documentElement: { clientWidth },
      body: {
        style: { position: '', top: '', left: '', right: '', width: '', overflow: 'hidden-by-someone', paddingRight: '' },
        setAttribute: (n) => attrs.add(n),
        removeAttribute: (n) => attrs.delete(n),
      },
    },
    scrollTo(arg, y) {
      const top = typeof arg === 'object' ? arg.top : y;
      win.scrolls.push(top);
      win.scrollY = top;
    },
    attrs,
  };
  return win;
}

const tick = () => new Promise(r => setTimeout(r, 0));

test('lock pins the body at minus the scroll offset; unlock restores styles and the exact offset', () => {
  const win = fakeWindow({ scrollY: 1234 });
  const lock = createScrollLock(win);
  lock.lock();
  const s = win.document.body.style;
  assert.equal(s.position, 'fixed');
  assert.equal(s.top, '-1234px');
  assert.equal(s.width, '100%');
  assert.equal(s.overflow, 'hidden');
  assert.ok(win.attrs.has('data-scroll-locked'));
  assert.equal(lock.isLocked(), true);
  assert.equal(lock.pageScrollY(), 1234);

  win.scrollY = 0; // what a fixed body reports while locked
  lock.unlock();
  assert.equal(s.position, '');
  assert.equal(s.top, '');
  assert.equal(s.overflow, 'hidden-by-someone', 'a style another component set is put back');
  assert.deepEqual(win.scrolls, [1234]);
  assert.equal(win.scrollY, 1234);
  assert.equal(lock.isLocked(), false);
  assert.ok(!win.attrs.has('data-scroll-locked'));
});

test('nested locks: only the outermost release unpins the page', () => {
  const win = fakeWindow({ scrollY: 300 });
  const lock = createScrollLock(win);
  lock.lock();
  lock.lock();
  assert.equal(lock.depth(), 2);
  lock.unlock();
  assert.equal(win.document.body.style.position, 'fixed');
  assert.deepEqual(win.scrolls, []);
  lock.unlock();
  assert.equal(win.document.body.style.position, '');
  assert.deepEqual(win.scrolls, [300]);
  lock.unlock(); // an extra release is a no-op
  assert.equal(lock.depth(), 0);
  assert.deepEqual(win.scrolls, [300]);
});

test('a classic scroll bar: the gutter is padded so the page does not shift', () => {
  const win = fakeWindow({ innerWidth: 1280, clientWidth: 1265 });
  const lock = createScrollLock(win);
  lock.lock();
  assert.equal(win.document.body.style.paddingRight, '15px');
  lock.unlock();
  assert.equal(win.document.body.style.paddingRight, '');
});

test('whenUnlocked runs now when free, else just after the last release', async () => {
  const win = fakeWindow({ scrollY: 50 });
  const lock = createScrollLock(win);
  const ran = [];
  lock.whenUnlocked(() => ran.push('free'));
  assert.deepEqual(ran, ['free']);

  lock.lock();
  lock.whenUnlocked(() => ran.push(`after:${win.scrollY}:${win.document.body.style.position}`));
  await tick();
  assert.deepEqual(ran, ['free'], 'not while locked');
  lock.unlock();
  assert.deepEqual(ran, ['free'], 'not synchronously inside the release');
  await tick();
  assert.deepEqual(ran, ['free', 'after:50:'], 'after the page is back where it was');
});

test('scrollTo without options support falls back to (x, y)', () => {
  const win = fakeWindow({ scrollY: 77 });
  const calls = [];
  win.scrollTo = (a, b) => { if (typeof a === 'object') throw new TypeError('no options'); calls.push([a, b]); };
  const lock = createScrollLock(win);
  lock.lock();
  lock.unlock();
  assert.deepEqual(calls, [[0, 77]]);
});

// ── Pull-to-refresh guard ──────────────────────────────────────────────────
// A tiny element tree: body > backdrop > panel > { head, body (scroller) }.
function el(name, parent, box = {}) {
  return { name, nodeType: 1, parentElement: parent || null, scrollTop: 0, scrollHeight: 100, clientHeight: 100, overflowY: 'visible', ...box };
}
function tree({ bodyScrollTop = 0, bodyOverflows = true } = {}) {
  const body = el('body', null, { overflowY: 'hidden' });
  const backdrop = el('backdrop', body);
  const panel = el('panel', backdrop);
  const head = el('head', panel);
  const sheetBody = el('sheet-body', panel, { overflowY: 'auto', clientHeight: 400, scrollHeight: bodyOverflows ? 900 : 400, scrollTop: bodyScrollTop });
  const field = el('field', sheetBody);
  return { body, head, sheetBody, field };
}
const oy = (e) => e.overflowY;

test('touchMayScroll: a downward drag on the header or a short step has nowhere to go', () => {
  const t = tree({ bodyOverflows: false });
  assert.equal(touchMayScroll(t.head, 0, 12, oy, t.body), false, 'header: would reach the refresh control');
  assert.equal(touchMayScroll(t.field, 0, 12, oy, t.body), false, 'step body that does not overflow');
  assert.equal(touchMayScroll(t.field, 0, -12, oy, t.body), false, 'upward too: nothing to scroll');
});

test('touchMayScroll: a drag a scrolling sheet body can take is let through, at its edges it is not', () => {
  const top = tree({ bodyScrollTop: 0 });
  assert.equal(touchMayScroll(top.field, 0, -12, oy, top.body), true, 'at the top, dragging up scrolls the content');
  assert.equal(touchMayScroll(top.field, 0, 12, oy, top.body), false, 'at the top, dragging down would pull the page');
  const mid = tree({ bodyScrollTop: 200 });
  assert.equal(touchMayScroll(mid.field, 0, 12, oy, mid.body), true);
  assert.equal(touchMayScroll(mid.field, 0, -12, oy, mid.body), true);
  const end = tree({ bodyScrollTop: 500 });
  assert.equal(touchMayScroll(end.field, 0, -12, oy, end.body), false, 'at the bottom, dragging up has nowhere to go');
  assert.equal(touchMayScroll(end.field, 0, 12, oy, end.body), true);
});

test('touchMayScroll: sideways drags and no movement are left alone; overflow: hidden is not a scroller', () => {
  const t = tree({ bodyOverflows: false });
  assert.equal(touchMayScroll(t.head, 30, 5, oy, t.body), true);
  assert.equal(touchMayScroll(t.head, 0, 0, oy, t.body), true);
  const hidden = tree({ bodyScrollTop: 200 });
  hidden.sheetBody.overflowY = 'hidden';
  assert.equal(touchMayScroll(hidden.field, 0, 12, oy, hidden.body), false);
});

function touchWindow() {
  const win = fakeWindow({ scrollY: 900 });
  const listeners = {};
  win.document.addEventListener = (type, fn, opts) => { listeners[type] = { fn, opts }; };
  win.document.removeEventListener = (type, fn) => { if (listeners[type] && listeners[type].fn === fn) delete listeners[type]; };
  win.getComputedStyle = (e) => ({ overflowY: e.overflowY });
  return { win, listeners };
}
const touchEvent = (target, x, y, extra = {}) => {
  const e = { target, touches: [{ clientX: x, clientY: y }], cancelable: true, prevented: false, ...extra };
  e.preventDefault = () => { e.prevented = true; };
  return e;
};

test('while locked, a downward drag on the sheet header is cancelled; released, the guard is gone', () => {
  const { win, listeners } = touchWindow();
  const t = tree({ bodyOverflows: false });
  win.document.body = Object.assign(t.body, { style: win.document.body.style, setAttribute() {}, removeAttribute() {} });
  const lock = createScrollLock(win);
  lock.lock();
  assert.equal(listeners.touchmove.opts.passive, false, 'must be able to cancel');
  listeners.touchstart.fn(touchEvent(t.head, 100, 100));
  const move = touchEvent(t.head, 100, 130);
  listeners.touchmove.fn(move);
  assert.equal(move.prevented, true);

  // Inside a sheet body with room to scroll up, the drag scrolls it.
  t.sheetBody.scrollHeight = 900; t.sheetBody.scrollTop = 300;
  listeners.touchstart.fn(touchEvent(t.field, 100, 100));
  const scroll = touchEvent(t.field, 100, 140);
  listeners.touchmove.fn(scroll);
  assert.equal(scroll.prevented, false);

  // A pinch, or a move the browser already committed to scrolling, is left alone.
  const pinch = touchEvent(t.head, 100, 140, { touches: [{ clientX: 0, clientY: 0 }, { clientX: 50, clientY: 50 }] });
  listeners.touchmove.fn(pinch);
  assert.equal(pinch.prevented, false);
  listeners.touchstart.fn(touchEvent(t.head, 100, 100));
  const committed = touchEvent(t.head, 100, 140, { cancelable: false });
  listeners.touchmove.fn(committed);
  assert.equal(committed.prevented, false);

  lock.lock();
  lock.unlock();
  assert.ok(listeners.touchmove, 'still locked by the outer pop-up');
  lock.unlock();
  assert.equal(listeners.touchmove, undefined);
  assert.equal(listeners.touchstart, undefined);
});

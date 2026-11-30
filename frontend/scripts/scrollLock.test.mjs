// Tests for frontend/src/ui/scrollLock.js — the body lock every pop-up takes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScrollLock } from '../src/ui/scrollLock.js';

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

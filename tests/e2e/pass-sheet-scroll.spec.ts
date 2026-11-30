/**
 * "When you type a plate in it slides you down all the way" (Gabe, iPhone app).
 *
 * The old "Register a parking pass" pop-up was a bottom sheet over a page that
 * could still scroll, with the plate box focused on open. On iOS the keyboard
 * opening made WebKit scroll the page underneath to the bottom. The fix: every
 * pop-up locks the page (frontend/src/ui/scrollLock.js, taken by useFocusTrap,
 * so by Sheet), nothing takes text focus on open, and the form-layout Sheet
 * follows window.visualViewport so its button bar stays above the keyboard.
 *
 * Self-contained: bundles tests/fixtures/passSheetHarness.jsx (the real sheet
 * over a long page) with the frontend's esbuild, serves it with
 * frontend/dashboard.html's stylesheet from a routed origin, and answers the
 * one API call. No backend, no login. WebKit with iPhone 14 emulation (the
 * mobile-safari project); skipped in the desktop Chromium project.
 *
 * What emulation cannot do is open a real on-screen keyboard. So the spec
 * proves the two things the bug needs: (1) while the sheet is open, nothing,
 * including focusing and typing in the plate box and the scroll calls iOS
 * makes to reveal a focused field, can move the page behind it, and closing
 * puts the page back at exactly the offset it had; (2) when the visual
 * viewport shrinks the way it does under the keyboard, the sheet's button bar
 * moves up to sit inside the visible part.
 */
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { test, expect, type Page } from '@playwright/test';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const HARNESS = path.resolve(__dirname, '../fixtures/passSheetHarness.jsx');
const ORIGIN = 'http://pass-sheet.test';
const API_ORIGIN = 'https://lotlogic-backend-production.up.railway.app'; // frontend/src/lib/api.js PRODUCTION_API
/** The page is scrolled well down, with the opener on screen (so a tap does not scroll it). */
let SCROLLED_TO = 0;

let bundle = '';
let html = '';

test.beforeAll(async () => {
  const esbuild = createRequire(path.join(FRONTEND_DIR, 'package.json'))('esbuild');
  const out = await esbuild.build({
    entryPoints: [HARNESS],
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'automatic',
    loader: { '.js': 'jsx' },
    nodePaths: [path.join(FRONTEND_DIR, 'node_modules')],
    define: { 'process.env.NODE_ENV': '"development"' },
    logLevel: 'silent',
  });
  bundle = out.outputFiles[0].text;
  const shell = fs.readFileSync(path.join(FRONTEND_DIR, 'dashboard.html'), 'utf8');
  const styles = (shell.match(/<style>[\s\S]*?<\/style>/g) || []).join('\n');
  html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"/>
${styles}</head><body class="theme-light"><div id="root"></div><script type="module" src="/harness.js"></script></body></html>`;
});

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'webkit', 'iOS WebKit behaviour: runs in the mobile-safari project');
});

async function open(page: Page, opts: { fakeKeyboard?: boolean; pop?: string } = {}) {
  if (opts.fakeKeyboard) {
    // A stand-in visualViewport the test can shrink like the keyboard does.
    await page.addInitScript(() => {
      const vv = new EventTarget() as EventTarget & { height: number; width: number; offsetTop: number; offsetLeft: number; scale: number };
      vv.height = window.innerHeight; vv.width = window.innerWidth; vv.offsetTop = 0; vv.offsetLeft = 0; vv.scale = 1;
      Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
      (window as any).__keyboard = (h: number) => { vv.height = h; vv.dispatchEvent(new Event('resize')); };
    });
  }
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/harness.js') return route.fulfill({ contentType: 'text/javascript', body: bundle });
    return route.fulfill({ contentType: 'text/html', body: html });
  });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(`${ORIGIN}/app${opts.pop ? `?pop=${opts.pop}` : ''}`);
  await expect(page.locator('#open')).toBeVisible();
  SCROLLED_TO = await page.evaluate(() => Math.round(document.getElementById('open')!.getBoundingClientRect().top + window.scrollY - 300));
  expect(SCROLLED_TO).toBeGreaterThan(1000);
  await page.evaluate((y) => window.scrollTo(0, y), SCROLLED_TO);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(SCROLLED_TO);
}

/** Where a row of the page behind sits on screen. */
const rowTop = (page: Page) => page.evaluate(() => document.querySelector('[data-row="40"]')!.getBoundingClientRect().top);
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Register a parking pass' });

test('typing a plate in the open sheet cannot move the page behind it', async ({ page }) => {
  await open(page);
  const before = await rowTop(page);
  const bodyPosition = await page.evaluate(() => getComputedStyle(document.body).position);

  // Opened from the keyboard, so there is an opener with focus to return to
  // (iOS does not focus a button on a tap).
  await page.locator('#open').focus();
  await page.keyboard.press('Enter');
  await expect(sheet(page)).toBeVisible();
  // Opening locks the page where it is.
  expect(await rowTop(page)).toBe(before);
  const lockedY = await page.evaluate(() => window.scrollY);

  // First focus is the title, not a text box: no keyboard on open.
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('H2');

  const plate = page.getByLabel('What is the plate?');
  await plate.tap();
  await expect(plate).toBeFocused();
  await page.keyboard.type('abc 1234');
  await expect(plate).toHaveValue('ABC 1234');
  await expect(sheet(page).getByText('Spaces and dashes are fine, we take them out.')).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(lockedY);
  expect(await rowTop(page)).toBe(before);

  // What iOS does when the keyboard opens: scroll the document to reveal the
  // focused field. Locked, the page has nowhere to go.
  await page.evaluate(() => {
    window.scrollTo(0, 100000);
    document.scrollingElement!.scrollTop = 100000;
    (document.activeElement as HTMLElement).scrollIntoView({ block: 'end' });
  });
  expect(await page.evaluate(() => window.scrollY)).toBe(lockedY);
  expect(await rowTop(page)).toBe(before);
  expect(await page.evaluate(() => getComputedStyle(document.body).position)).toBe('fixed');

  // The sheet fills the phone screen.
  const box = (await sheet(page).boundingBox())!;
  const vp = page.viewportSize()!;
  expect(Math.round(box.width)).toBe(vp.width);
  expect(Math.round(box.height)).toBe(vp.height);

  // Closing puts the page back at exactly the offset it had, and focus back on the opener.
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(SCROLLED_TO);
  expect(await rowTop(page)).toBe(before);
  expect(await page.evaluate(() => getComputedStyle(document.body).position)).toBe(bodyPosition);
  await expect(page.locator('#open')).toBeFocused();
});

test('control: without a sheet open, the same scroll calls do move the page', async ({ page }) => {
  // So the probe above is a real one: it is what moved the page under the old pop-up.
  await open(page);
  const before = await rowTop(page);
  await page.evaluate(() => {
    window.scrollTo(0, 100000);
    document.querySelector('[data-row="79"]')!.scrollIntoView({ block: 'end' });
  });
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(SCROLLED_TO);
  expect(await rowTop(page)).toBeLessThan(before);
});

test('with the keyboard up, the button bar sits above it', async ({ page }) => {
  await open(page, { fakeKeyboard: true });
  await page.locator('#open').tap();
  await page.getByLabel('What is the plate?').tap();
  const next = sheet(page).getByRole('button', { name: 'Next' });
  const vp = page.viewportSize()!;
  expect(Math.round((await next.boundingBox())!.y + (await next.boundingBox())!.height)).toBeGreaterThan(vp.height - 120);

  const keyboardTop = vp.height - 336;
  await page.evaluate((h) => (window as any).__keyboard(h), keyboardTop);
  await expect.poll(async () => {
    const b = await next.boundingBox();
    return b ? b.y + b.height : Infinity;
  }).toBeLessThanOrEqual(keyboardTop);
  await expect(page.getByLabel('What is the plate?')).toBeInViewport();

  await page.evaluate((h) => (window as any).__keyboard(h), vp.height);
  await expect.poll(async () => (await next.boundingBox())!.y).toBeGreaterThan(keyboardTop);
});

test('three steps, Back, Register, Register another', async ({ page }) => {
  await open(page);
  let posted: any = null;
  await page.route(`${API_ORIGIN}/visitor_passes/partner-register`, async (route) => {
    posted = route.request().postDataJSON();
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ id: '0f8e3c1a-0000-4000-8000-00000a1b2c3d', plate_text: 'ABC1234', valid_until: '2026-12-01T20:00:00Z', reference_id: '0a1b2c3d' }),
    });
  });

  await page.locator('#open').tap();
  const s = sheet(page);
  await expect(s.getByText('Step 1 of 3 · Norman Lofts')).toBeVisible();

  // Step 1: the plate is required.
  await s.getByRole('button', { name: 'Next' }).tap();
  await expect(s.getByText('Enter the plate, like ABC1234.')).toBeVisible();
  await s.getByLabel('What is the plate?').fill('abc-1234');
  await s.getByRole('button', { name: 'Next' }).tap();

  // Step 2: the car.
  await expect(s.getByText('Step 2 of 3 · Norman Lofts')).toBeVisible();
  await expect(s.getByRole('heading', { name: 'What car is it?' })).toBeFocused();
  await s.getByRole('button', { name: 'Next' }).tap();
  await expect(s.getByText('Pick the color.')).toBeVisible();
  await s.getByRole('button', { name: 'Black', exact: true }).tap();
  await expect(s.getByRole('button', { name: 'Black', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await s.getByLabel('Make', { exact: true }).fill('Honda');
  await s.getByLabel('Model', { exact: true }).fill('Civic');

  // Back keeps what was typed.
  await s.getByRole('button', { name: 'Back' }).tap();
  await expect(s.getByLabel('What is the plate?')).toHaveValue('ABC-1234');
  await s.getByRole('button', { name: 'Next' }).tap();
  await expect(s.getByLabel('Model', { exact: true })).toHaveValue('Civic');
  await s.getByRole('button', { name: 'Next' }).tap();

  // Step 3: unit, how long, summary.
  await expect(s.getByText('Step 3 of 3 · Norman Lofts')).toBeVisible();
  await s.getByLabel('Unit').fill('214');
  await s.getByRole('button', { name: '2 days' }).tap();
  await expect(s.getByTestId('pass-summary')).toContainText('ABC1234');
  await expect(s.getByTestId('pass-summary')).toContainText('black Honda Civic · Unit 214 · 2 days');
  await s.getByRole('button', { name: 'Register parking pass' }).tap();

  await expect(s.getByText('Registered', { exact: true })).toBeVisible();
  await expect(s.getByText('Reference 0a1b2c3d')).toBeVisible();
  expect(posted).toMatchObject({
    property_id: 'prop-norman', plate_text: 'ABC1234', host_unit: '214', stay_hours: 48,
    vehicle_color: 'black', vehicle_make: 'Honda', vehicle_model: 'Civic',
    is_temp_tag: false, tag_expiration: null, visitor_name: null, phone: null, email: null,
  });
  expect(typeof posted.submission_idempotency_key).toBe('string');
  const firstKey = posted.submission_idempotency_key;

  await s.getByRole('button', { name: 'Register another' }).tap();
  await expect(s.getByText('Step 1 of 3 · Norman Lofts')).toBeVisible();
  await expect(s.getByLabel('What is the plate?')).toHaveValue('');
  // A fresh pass gets a fresh idempotency key.
  await s.getByLabel('What is the plate?').fill('xyz9');
  await s.getByRole('button', { name: 'Next' }).tap();
  await s.getByRole('button', { name: 'White', exact: true }).tap();
  await s.getByLabel('Make', { exact: true }).fill('Ford');
  await s.getByLabel('Model', { exact: true }).fill('Focus');
  await s.getByRole('button', { name: 'Next' }).tap();
  await s.getByRole('button', { name: 'Register parking pass' }).tap();
  await expect(s.getByText('Registered', { exact: true })).toBeVisible();
  expect(posted.submission_idempotency_key).not.toBe(firstKey);
  expect(posted.stay_hours).toBe(24);

  // Nothing on the sheet names a fee.
  expect(await s.innerText()).not.toMatch(/\$\s?\d/);
  await s.getByRole('button', { name: 'Close' }).tap();
  expect(await page.evaluate(() => window.scrollY)).toBe(SCROLLED_TO);
});

test('a refusal from the server sends the user to the right step', async ({ page }) => {
  await open(page);
  await page.route(`${API_ORIGIN}/visitor_passes/partner-register`, (route) => route.fulfill({
    status: 400, contentType: 'application/json',
    body: JSON.stringify({ detail: 'vehicle_required', missing: ['vehicle_model'] }),
  }));
  await page.locator('#open').tap();
  const s = sheet(page);
  await s.getByLabel('What is the plate?').fill('ABC1234');
  await s.getByRole('button', { name: 'Next' }).tap();
  await s.getByRole('button', { name: 'Red', exact: true }).tap();
  await s.getByLabel('Make', { exact: true }).fill('Kia');
  await s.getByLabel('Model', { exact: true }).fill('Soul');
  await s.getByRole('button', { name: 'Next' }).tap();
  await s.getByRole('button', { name: 'Register parking pass' }).tap();
  await expect(s.getByText('Step 2 of 3 · Norman Lofts')).toBeVisible();
  await expect(s.getByText('Add the make, model and color.')).toBeVisible();
  await expect(s.getByLabel('Model', { exact: true })).toBeFocused();
  expect(await s.innerText()).not.toContain('vehicle_required');
});

test('every step has a way out: Close sits next to Back on steps 2 and 3', async ({ page }) => {
  await open(page);
  await page.locator('#open').tap();
  const s = sheet(page);
  await expect(s.getByRole('button', { name: 'Back' })).toHaveCount(0);
  await expect(s.getByRole('button', { name: 'Close' })).toHaveCount(1);
  await s.getByLabel('What is the plate?').fill('ABC1234');
  await s.getByRole('button', { name: 'Next' }).tap();
  await expect(s.getByText('Step 2 of 3 · Norman Lofts')).toBeVisible();
  await expect(s.getByRole('button', { name: 'Back' })).toBeVisible();
  await expect(s.getByRole('button', { name: 'Close' })).toBeVisible();
  await s.getByRole('button', { name: 'Black', exact: true }).tap();
  await s.getByLabel('Make', { exact: true }).fill('Honda');
  await s.getByLabel('Model', { exact: true }).fill('Civic');
  await s.getByRole('button', { name: 'Next' }).tap();
  await expect(s.getByText('Step 3 of 3 · Norman Lofts')).toBeVisible();
  // Back on the left, Close on the right, both inside the screen.
  const back = (await s.getByRole('button', { name: 'Back' }).boundingBox())!;
  const close = (await s.getByRole('button', { name: 'Close' }).boundingBox())!;
  expect(back.x).toBeLessThan(close.x);
  expect(close.x + close.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await s.getByRole('button', { name: 'Close' }).tap();
  await expect(sheet(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(SCROLLED_TO);
});

test('the keyboard\'s done key in the last step does not register the pass', async ({ page }) => {
  await open(page);
  let posts = 0;
  await page.route(`${API_ORIGIN}/visitor_passes/partner-register`, (route) => {
    posts += 1;
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ plate_text: 'ABC1234', reference_id: 'r1' }) });
  });
  await page.locator('#open').tap();
  const s = sheet(page);
  await s.getByLabel('What is the plate?').fill('ABC1234');
  // Earlier steps: Enter is still Next.
  await s.getByLabel('What is the plate?').press('Enter');
  await expect(s.getByText('Step 2 of 3 · Norman Lofts')).toBeVisible();
  await s.getByRole('button', { name: 'Black', exact: true }).tap();
  await s.getByLabel('Make', { exact: true }).fill('Honda');
  await s.getByLabel('Model', { exact: true }).fill('Civic');
  await s.getByRole('button', { name: 'Next' }).tap();

  const unit = s.getByLabel('Unit');
  await unit.tap();
  await page.keyboard.type('214');
  await page.keyboard.press('Enter');
  await expect(unit).not.toBeFocused();
  await s.getByRole('button', { name: 'Add a name, phone or email' }).tap();
  for (const box of [s.locator('.pass-contact input').nth(0), s.locator('.pass-contact input').nth(1), s.locator('.pass-contact input').nth(2)]) {
    await box.tap();
    await page.keyboard.press('Enter');
  }
  await page.waitForTimeout(300);
  expect(posts).toBe(0);
  await expect(s.getByText('Step 3 of 3 · Norman Lofts')).toBeVisible();

  await s.getByRole('button', { name: '3 days' }).tap();
  await s.getByRole('button', { name: 'Register parking pass' }).tap();
  await expect(s.getByText('Registered', { exact: true })).toBeVisible();
  expect(posts).toBe(1);
});

test('with a sheet open, a downward drag it cannot scroll is cancelled (no pull-to-refresh)', async ({ page }) => {
  await open(page);
  await page.locator('#open').tap();
  await expect(sheet(page)).toBeVisible();
  // Drag down on an element; report whether the page cancelled the move.
  const drag = (selector: string, dy: number) => page.evaluate(([sel, d]) => {
    const target = document.querySelector(sel as string)!;
    const r = target.getBoundingClientRect();
    const x = r.left + r.width / 2; const y = r.top + Math.min(r.height / 2, 20);
    // WebKit has no Touch constructor: a plain event carrying a touch list.
    const ev = (type: string, yy: number | null) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      const list = yy == null ? [] : [{ identifier: 1, target, clientX: x, clientY: yy }];
      Object.defineProperty(e, 'touches', { value: list });
      return e;
    };
    target.dispatchEvent(ev('touchstart', y));
    const move = ev('touchmove', y + (d as number));
    target.dispatchEvent(move);
    target.dispatchEvent(ev('touchend', null));
    return move.defaultPrevented;
  }, [selector, dy] as const);

  // Header, footer, and the short step-1 body: nothing there scrolls up.
  expect(await drag('.sheet-head', 40)).toBe(true);
  expect(await drag('.sheet-foot', 40)).toBe(true);
  expect(await drag('.pass-step', 40)).toBe(true);
  // A sheet body with room to scroll up takes the drag.
  await page.evaluate(() => {
    const b = document.querySelector('.sheet-body') as HTMLElement;
    const pad = document.createElement('div'); pad.style.height = '2000px'; pad.id = 'pad';
    b.appendChild(pad); b.scrollTop = 300;
  });
  expect(await drag('.pass-step', 40)).toBe(false);
  await page.evaluate(() => document.getElementById('pad')!.remove());

  // Closed, the guard is gone: the page scrolls as always.
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  expect(await drag('[data-row="40"]', 40)).toBe(false);
});

test('a pop-up drawn inside an animated page stays on screen while the page is locked', async ({ page }) => {
  // partner-requests "Decline needs a reason" on iPhone: the page wrapper's
  // filled entrance animation made it the containing block of the dialog's
  // fixed overlay, so pinning the body at -scrollY carried the overlay (and
  // its "Decline request" button) above the top of the screen, where nothing
  // could scroll to it.
  await open(page, { pop: 'decline' });
  await page.locator('#open').click();
  const dialog = page.getByRole('dialog', { name: /Decline this request/ });
  await expect(dialog).toBeVisible();
  // Where the page was when the lock took it (the click on the opener can move
  // the page a few pixels first, so this, not SCROLLED_TO, is what close restores).
  const lockedAt = await page.evaluate(() => -parseFloat(document.body.style.top || '0'));
  expect(lockedAt).toBeGreaterThan(1000);
  const vh = await page.evaluate(() => window.innerHeight);
  for (const name of ['Cancel', 'Decline request']) {
    const box = await dialog.getByRole('button', { name }).boundingBox();
    expect(box, name).not.toBeNull();
    expect(box!.y, `${name} top`).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height, `${name} bottom`).toBeLessThanOrEqual(vh);
  }
  await dialog.getByRole('textbox').fill('Wrong car');
  // Typing in the dialog did not move the page behind it.
  expect(await page.evaluate(() => -parseFloat(document.body.style.top || '0'))).toBe(lockedAt);
  await dialog.getByRole('button', { name: 'Decline request' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(lockedAt);
});

/**
 * The property page, simplified (mockup approved 2026-11-30: Property.dc.html, PropertyPhone.dc.html),
 * as the tow company sees it (and a platform admin in "View as Partner"): the header with the plate
 * check, ONE "Needs attention" list, the three tabs (On the property now · Parking passes · History),
 * "More" and Settings, and on a phone the segmented Now / Passes / History row and its own bottom bar.
 * Platform admins at an apartment get LotLogic's screen instead (property-office-admin.spec.ts).
 * docs/property-page.md says who gets this page and where every old section went.
 *
 * Self-contained like office-today.spec.ts: builds and serves THIS branch's frontend, starts signed in
 * from a stored session (tests/fixtures/dashboardWorld.ts) and answers every call from the mock world.
 * No backend, no logins, no production data. Screenshots land in tests/test-results/dash-screens/.
 */
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';
import {
  DESKTOP, PHONE, PROPERTIES, WORLD_USE,
  createWorld, enter, problems, settle, type World,
} from '../fixtures/dashboardWorld';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); });
test.afterAll(async () => { await server.close(); });
test.use(WORLD_USE);

const MAYFIELD = PROPERTIES.mayfield;   // cameras, N Style Towing, cars on the property

const simple = (page: Page) => page.getByTestId('property-simple');
const tab = (page: Page, name: string) => page.getByRole('tablist', { name: 'Property' }).getByRole('tab', { name, exact: true });
const panel = (page: Page) => page.locator('#pp-panel');
/** The tabs as drawn (a laptop shows the long names, a phone the short ones; the other set is display: none). */
async function expectTabs(page: Page, names: string[]) {
  const tabs = page.getByRole('tablist', { name: 'Property' }).getByRole('tab');
  await expect(tabs).toHaveCount(names.length);
  await expect.poll(async () => (await tabs.allInnerTexts()).map((t) => t.trim())).toEqual(names);
}

function expectClean(world: World, allow: Array<RegExp | string> = []) {
  expect(problems(world, allow)).toEqual({ unhandled: [], consoleErrors: [] });
}

function cameraNames(world: World): string[] {
  const rows = (world.tables.alpr_cameras ?? []) as Array<{ name?: string }>;
  return rows.map((c) => c.name ?? '').filter((n) => n.length > 3);
}

/** The phone never scrolls sideways. */
async function expectNoSideScroll(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(0);
}

// A platform admin no longer gets this page at an apartment (Gabe, 2026-11-30: "Office screen is our
// page"): they get the office's Today | Vehicles with LotLogic's places behind More, covered by
// property-office-admin.spec.ts. What stays here is the tow company's page (and "View as Partner",
// whose session is the tow company's).

// ── The tow company's version (N Style Towing, signed in as its admin): Mayfield has cameras, Fort Mill none ──
const FORT_MILL = PROPERTIES.fortMill;
const FORT_MILL_TOW = 'T-2049';   // the one thing waiting on the tow company (dashboardWorld.ts)
const NO_MONEY = /\$\s?\d|\bfees?\b|\brevenue\b|\bearnings\b|\bbilling\b|\binvoices?\b/i;

async function openAsTowCompany(page: Page, p = MAYFIELD) {
  const world = await enter(page, server.origin, 'partner', { path: `/app?property=${p.id}` });
  await expect(simple(page)).toBeVisible({ timeout: 30_000 });
  return world;
}

test.describe('Property page, simplified, as the tow company @desktop-only', () => {
  test.describe('1280 px', () => {
    test.use({ viewport: DESKTOP });

    for (const p of [MAYFIELD, FORT_MILL]) {
      test(`${p.name}: the simplified page, and no camera, fee or revenue on Now › Cards, Now › List, History or Requests`, async ({ page }) => {
        const world = await openAsTowCompany(page, p);
        await expect(page.getByRole('heading', { level: 1, name: p.name })).toBeVisible();
        await expectTabs(page, ['On the property now', 'Parking passes', 'History']);
        const words = async (where: string) => {
          await settle(page, world);
          const text = await page.locator('#main-content').innerText();
          expect(text, where).not.toMatch(/\b(residents?|visitors?|guests?|permanent|temporary|drivers?)\b/i);
          expect(text, where).not.toMatch(/\bcameras?\b/i);
          expect(text, where).not.toMatch(NO_MONEY);
          for (const name of cameraNames(world)) expect(text, where).not.toContain(name);
        };
        await words('Now › Cards');
        if (p === FORT_MILL) await expect(page.getByTestId('pp-now-empty')).toBeVisible();
        else await expect(panel(page).getByTestId('car-card').first()).toBeVisible();

        // Now › List is the tow company's Live list.
        await panel(page).getByRole('group', { name: 'Show the cars as' }).getByRole('button', { name: 'List' }).click();
        if (p === FORT_MILL) {
          await expect(page.getByTestId('live-no-camera')).toContainText('Cars on the property show here once LotLogic finishes setup.', { timeout: 30_000 });
        } else {
          await expect(page.getByTestId('live-tab')).toBeVisible({ timeout: 30_000 });
        }
        await words('Now › List');

        await tab(page, 'History').click();
        await expect(panel(page)).toBeVisible();
        await words('History');

        // More holds only Requests for the tow company (the plate reads and tow notices are LotLogic's).
        await page.getByRole('button', { name: 'More', exact: true }).click();
        await expect(page.getByTestId('pp-more-menu').getByRole('button')).toHaveText([/^Requests/]);
        await page.getByTestId('pp-more-menu').getByRole('button', { name: /^Requests/ }).click();
        await expect(page.getByTestId('pp-panel-requests')).toBeVisible();
        await words('Requests');
        expectClean(world);
      });
    }

    test('a parking pass registered here is in Check a plate the moment its form closes', async ({ page }) => {
      const world = await openAsTowCompany(page, MAYFIELD);
      const plate = 'NEW4242';
      // POST /visitor_passes/partner-register: an active short-term pass, in the passes payload's `guests` from then on.
      world.overrides.push({
        method: 'POST', url: '/visitor_passes/partner-register', respond: () => {
          const like = world.guests[0];
          const at = world.now.toISOString();
          const until = new Date(world.now.getTime() + 24 * 3_600_000).toISOString();
          world.guests.push({ ...like, id: 'pass-new-4242', property_id: MAYFIELD.id, plate_text: plate, back_plate: null, status: 'active', valid_from: at, valid_until: until, created_at: at });
          return { json: { id: 'pass-new-4242', plate_text: plate, valid_until: until, reference_id: 'VP-4242' } };
        },
      });
      const search = page.getByRole('search', { name: 'Check a plate' });
      const check = async () => {
        await search.getByRole('textbox').fill(plate);
        await search.getByRole('button', { name: 'Check' }).click();
      };
      await settle(page, world);
      await check();
      await expect(page.getByTestId('plate-result')).toContainText('Not registered');

      await page.getByTestId('pp-head').getByRole('button', { name: /Parking pass/ }).click();
      // The three-step pass form (#321): plate, then the car, then the unit.
      const form = page.getByRole('dialog', { name: 'Register a parking pass' });
      await form.getByLabel('What is the plate?').fill(plate);
      await form.getByRole('button', { name: 'Next' }).click();
      await form.getByRole('button', { name: 'Black', exact: true }).click();
      await form.getByLabel('Make', { exact: true }).fill('Honda');
      await form.getByLabel('Model', { exact: true }).fill('Civic');
      await form.getByRole('button', { name: 'Next' }).click();
      await form.getByLabel('Unit').fill('214');
      await form.getByRole('button', { name: 'Register parking pass' }).click();
      await expect(form.getByText('Registered', { exact: true })).toBeVisible();
      await form.getByRole('button', { name: 'Close' }).click();
      await expect(form).toBeHidden();
      await check();
      await expect(page.getByTestId('plate-result')).toContainText('Parking pass');
      await expect(page.getByTestId('plate-result')).not.toContainText('Not registered');
      await settle(page, world);
      expectClean(world);
    });

    // The page's keyboard, which the platform admin's cases covered before they moved to LotLogic's screen.
    test('the keyboard: More is a disclosure, a place takes the focus, Back returns it to the tab, Home and End', async ({ page }) => {
      const world = await openAsTowCompany(page, MAYFIELD);
      const more = page.getByRole('button', { name: 'More', exact: true });
      const list = page.getByTestId('pp-more-menu');
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await more.click();
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      await expect(list).toHaveAttribute('id', (await more.getAttribute('aria-controls'))!);
      await list.getByRole('button').first().focus();
      await page.keyboard.press('Escape');
      await expect(list).toHaveCount(0);
      await expect(more).toBeFocused();

      await tab(page, 'History').click();
      await more.click();
      await list.getByRole('button', { name: /^Requests/ }).click();
      await expect(page.getByTestId('pp-panel-requests').locator('.pp-place-head h2')).toBeFocused();
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(page.locator('#pp-tab-history')).toBeFocused();
      await expect(tab(page, 'History')).toHaveAttribute('aria-selected', 'true');

      await page.keyboard.press('Home');
      await expect(page.locator('#pp-tab-now')).toBeFocused();
      await page.keyboard.press('End');
      await expect(page.locator('#pp-tab-history')).toBeFocused();
      await page.keyboard.press('ArrowLeft');
      await expect(page.locator('#pp-tab-passes')).toBeFocused();
      await settle(page, world);
      expectClean(world);
    });

    test('Escape outside More leaves the focus where it is: in Check a plate, in the pass form', async ({ page }) => {
      const world = await openAsTowCompany(page, MAYFIELD);
      const more = page.getByRole('button', { name: 'More', exact: true });
      const list = page.getByTestId('pp-more-menu');
      const box = page.getByRole('search', { name: 'Check a plate' }).getByRole('textbox');
      await more.focus();
      await page.keyboard.press('Enter');
      await expect(list).toBeVisible();
      await box.focus();
      await page.keyboard.press('Escape');
      await expect(box).toBeFocused();
      await expect(more).not.toBeFocused();

      // The pass form opened from the keyboard while the list is open: Escape in its plate field stays there.
      if (!(await list.isVisible())) { await more.focus(); await page.keyboard.press('Enter'); }
      await expect(list).toBeVisible();
      const opener = page.getByTestId('pp-head').getByRole('button', { name: /Parking pass/ });
      await opener.focus();
      await page.keyboard.press('Enter');
      // The pass form (#321) takes no text focus on open; Escape in it closes the
      // form and hands the focus back to its opener, never to More behind it.
      const form = page.getByRole('dialog', { name: 'Register a parking pass' });
      const field = form.getByLabel('What is the plate?');
      await field.focus();
      await page.keyboard.type('XY');
      await expect(field).toHaveValue('XY');
      await page.keyboard.press('Escape');
      await expect(form).toBeHidden();
      await expect(opener).toBeFocused();
      await expect(more).not.toBeFocused();
      await settle(page, world);
      expectClean(world);
    });

    test('Settings: no QR codes and no upsell, no camera setup, no fees', async ({ page, browser }) => {
      // Fort Mill without the QR feature, so the QR upsell is drawn for whoever may see it.
      const noQr = (w: World) => {
        for (const p of (w.authMe.properties ?? []) as Array<{ id: string; features?: Record<string, unknown> }>) {
          if (p.id === FORT_MILL.id) p.features = { ...p.features, qr: false };
        }
        return w;
      };
      // LotLogic does see it there (More › Settings on its own screen): the world draws the upsell the tow company must not get.
      const adminPage = await browser.newPage({ viewport: DESKTOP, ...WORLD_USE });
      const adminWorld = await enter(adminPage, server.origin, noQr(createWorld('admin')), { path: `/app?property=${FORT_MILL.id}` });
      await expect(adminPage.getByTestId('property-office-admin')).toBeVisible({ timeout: 30_000 });
      await adminPage.locator('.ot-head').getByRole('button', { name: 'More', exact: true }).click();
      await adminPage.getByTestId('pp-more-menu').getByRole('button', { name: 'Settings' }).click();
      await expect(adminPage.getByTestId('pp-panel-settings').getByTestId('upsell-panel').filter({ hasText: 'QR codes' })).toBeVisible({ timeout: 30_000 });
      await settle(adminPage, adminWorld);
      await adminPage.close();

      const world = noQr(createWorld('partner'));
      await enter(page, server.origin, world, { path: `/app?property=${FORT_MILL.id}` });
      await expect(simple(page)).toBeVisible({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const settings = page.getByTestId('pp-panel-settings');
      await expect(settings).toBeVisible();
      await settle(page, world);
      await expect(settings.locator('.pd-qr-tile')).toHaveCount(0);
      await expect(settings.getByTestId('upsell-panel')).toHaveCount(0);
      await expect(settings).not.toContainText(/\bQR\b/);
      await expect(settings).not.toContainText(/\bcameras?\b/i);
      await expect(settings).not.toContainText(NO_MONEY);
      expectClean(world);
    });
  });

});

// Runs on the iPhone project too (WebKit, the engine of the app's WebView).
test.describe('Property page on a phone, as the tow company', () => {
  test.describe('390 px', () => {
    test('the phone bar replaces the app\'s and keeps its Requests badge, counted across every property', async ({ page }) => {
      await page.setViewportSize(PHONE);
      const world = await openAsTowCompany(page, MAYFIELD);
      const bar = page.getByTestId('pp-bottom-nav');
      await expect(bar).toBeVisible();
      await expect(page.locator('.bottom-nav')).toBeHidden();
      await expect(bar.getByRole('button')).toHaveText(['Properties', /^Requests/, 'Account']);
      // Fort Mill's open tow (T-2049) is the one thing waiting: the app's badge says 1, and so does the bar.
      const requests = bar.getByRole('button', { name: /^Requests/ });
      await expect(requests.locator('.pp-nav-badge')).toHaveText('1', { timeout: 30_000 });
      await expect(requests).toHaveAccessibleName('Requests, 1 pending');
      await expectNoSideScroll(page);
      await settle(page, world);
      const text = `${await page.locator('#main-content').innerText()} ${await bar.innerText()}`;
      expect(text).not.toMatch(NO_MONEY);
      expect(text).not.toMatch(/\bcameras?\b/i);

      // The count is of the app's Requests, so Requests opens the app's Requests, where Fort Mill's tow is.
      await requests.click();
      await expect(page.getByRole('tablist', { name: 'Filter requests' })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(FORT_MILL_TOW).first()).toBeVisible({ timeout: 30_000 });
      await expect(simple(page)).toHaveCount(0);
      await settle(page, world);
      expectClean(world);
    });

    test('the bar\'s badge follows a change seen on this property\'s Requests at once, not a minute later', async ({ page }) => {
      await page.setViewportSize(PHONE);
      const world = createWorld('partner');
      await page.clock.install({ time: world.now });
      await enter(page, server.origin, world, { clock: false, path: `/app?property=${FORT_MILL.id}` });
      await expect(simple(page)).toBeVisible({ timeout: 30_000 });
      const badge = page.getByTestId('pp-bottom-nav').getByRole('button', { name: /^Requests/ }).locator('.pp-nav-badge');
      await expect(badge).toHaveText('1', { timeout: 30_000 });
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByTestId('pp-more-menu').getByRole('button', { name: /^Requests/ }).click();
      await expect(page.getByTestId('pp-panel-requests').getByText(FORT_MILL_TOW).first()).toBeVisible({ timeout: 30_000 });
      await settle(page, world);
      const badgeReads = () => world.calls.filter((c) => c.method === 'GET' && c.path === '/partner/properties').length;
      const before = badgeReads();

      // The tow is taken care of; this property's Requests sees it on its next read (every 30 s).
      Object.assign(world.requests.find((r) => r.ref === FORT_MILL_TOW)!, { status: 'fulfilled', resolution: 'towed', resolved_at: world.now.toISOString() });
      await page.clock.runFor(31_000);
      await settle(page, world);
      expect(badgeReads()).toBe(before + 1);                     // the app re-counted then, not on its own minute
      await expect(badge).toHaveCount(0);
      expectClean(world);
    });

    test('the bar\'s badge counts a property waiting for the tow company to confirm, as the backend lists it', async ({ page }) => {
      await page.setViewportSize(PHONE);
      const world = createWorld('partner');
      // routers/partner_properties.py answers `{properties: [...]}`.
      world.overrides.push({
        method: 'GET', url: /\/partner\/properties\?verification_status=pending/,
        respond: () => ({ json: { properties: [{ id: 'pending-prop-1', name: 'Harbor Point', address: '1 Harbor Point Dr', verification_status: 'pending', created_at: world.now.toISOString(), manager: { name: 'Pat Lee', position: null, phone: null }, active_holds: 0 }] } }),
      });
      await enter(page, server.origin, world, { path: `/app?property=${MAYFIELD.id}` });
      await expect(simple(page)).toBeVisible({ timeout: 30_000 });
      const requests = page.getByTestId('pp-bottom-nav').getByRole('button', { name: /^Requests/ });
      await expect(requests.locator('.pp-nav-badge')).toHaveText('2', { timeout: 30_000 });   // Fort Mill's tow and the property to confirm
      await settle(page, world);
      expectClean(world);
    });
  });
});

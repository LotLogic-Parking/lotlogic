/**
 * The office day timeline (docs/superpowers/specs/2026-12-02-office-day-timeline-design.md):
 * Today's day ribbon and Day in periods, On Property's shared clock, and the
 * car panel both tabs share. Self-contained like office-today.spec.ts: builds
 * and serves THIS branch's frontend and answers every call from the mock world
 * (tests/fixtures/dashboardWorld.ts, Mayfield Memorial at 2:30 PM on Nov 16).
 *
 * The owner's rules this guards: every car says Resident or Visitor, what a
 * visitor holds is a "parking pass", boot answers are Enforce / Do not
 * enforce, no camera information and no money anywhere on the office's screens.
 *
 * Screenshots (1280 and 390 px, light and dark) land in tests/test-results/dash-screens/.
 */
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';
import { DESKTOP, PHONE, WORLD_USE, enter, problems, setTheme, settle, shoot, type World } from '../fixtures/dashboardWorld';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); });
test.afterAll(async () => { await server.close(); });
test.use(WORLD_USE);

const switchButton = (page: Page, name: RegExp) => page.getByRole('group', { name: 'Show' }).getByRole('button', { name });

async function expectOfficeRules(page: Page) {
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(/\$\s?\d/);                                        // no money
  expect(text).not.toMatch(/camera|Mayfield Entrance/i);                      // no camera information
  expect(text).not.toMatch(/\b(visitor|guest|resident)s?\s+pass(es)?\b/i);    // only "parking pass"
  expect(text).not.toMatch(/\b(permanent|temporary)\b/i);
}

function expectClean(world: World) {
  expect(problems(world, [])).toEqual({ unhandled: [], consoleErrors: [] });
}

test.describe('Office › day timeline @desktop-only', () => {
  test.describe('1280 px', () => {
    test.use({ viewport: DESKTOP });

    test('Today: the headline, the ribbon, the periods, and the car panel', async ({ page }) => {
      const world = await enter(page, server.origin, 'officeCameras');
      const day = page.getByTestId('today-day');
      await expect(day).toBeVisible({ timeout: 30_000 });
      await expect(switchButton(page, /^On Property/)).toBeVisible();
      await expect(switchButton(page, /^Vehicles/)).toHaveCount(0);
      // Three visitors here without a parking pass: KMD4821 (dispatched), HBT2290 (just came in), VIS9034 (its pass ended).
      await expect(day.locator('.od-h1')).toHaveText('3 visitors have no parking pass.');
      await expect(day.getByRole('region', { name: 'The day, hour by hour' })).toBeVisible();
      await expect(day.locator('.od-hour')).toHaveCount(24);
      await expect(day.getByText('Sunrise', { exact: false }).first()).toBeVisible();   // Mayfield has coordinates
      // Visitors are cards; residents fold into a line.
      const cards = day.getByTestId('day-card');
      await expect(cards.first()).toBeVisible();
      await expect(day.locator('.od-resline').first()).toContainText(/resident/);
      await expect(day.getByText('Visitor · No parking pass').first()).toBeVisible();
      await cards.filter({ hasText: 'KMD4821' }).click();
      const panel = page.getByTestId('car-panel');
      await expect(panel).toBeVisible();
      await expect(panel.locator('.od-panel-plate')).toHaveText('KMD4821');
      await expect(panel.getByRole('region', { name: 'What happened' })).toContainText('Came in');
      await expect(panel.getByRole('region', { name: 'What you can do' })).toContainText('Request a tow');
      await expect(panel.getByRole('region', { name: 'What you can do' })).toContainText('Give a parking pass');   // the office gives one from here
      await expectOfficeRules(page);
      await shoot(page, 'office-day-today', { world });
      expectClean(world);
    });

    test('On Property: one clock, visitors first, residents quiet, the same panel; the pick carries over', async ({ page }) => {
      const world = await enter(page, server.origin, 'officeCameras');
      await expect(page.getByTestId('today-day')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('day-card').filter({ hasText: 'HBT2290' }).click();
      await switchButton(page, /^On Property/).click();
      const here = page.getByTestId('office-on-property');
      await expect(here).toBeVisible();
      await expect(here.locator('.od-h1')).toHaveText('9 cars on the property');
      await expect(here.getByRole('button', { name: 'Longest here' })).toHaveAttribute('aria-pressed', 'true');
      const rows = here.getByRole('region', { name: 'Visitors' }).getByTestId('stay-row');
      await expect(rows).toHaveCount(5);
      await expect(rows.first()).toContainText('VIS4821');                        // here longest of the visitors
      await here.getByRole('button', { name: 'Newest first' }).click();
      await expect(rows.first()).toContainText('HBT2290');
      // The car picked on Today is still picked here.
      await expect(page.getByTestId('car-panel').locator('.od-panel-plate')).toHaveText('HBT2290');
      await expect(here.getByRole('region', { name: 'Residents' })).toContainText('Resident · Unit');
      await here.getByRole('button', { name: /^No parking pass/ }).click();
      await expect(rows).toHaveCount(3);
      await expect(here).toContainText('residents are hidden while you look at cars with no parking pass');
      await here.getByRole('button', { name: /^Everyone/ }).click();
      await expectOfficeRules(page);
      await shoot(page, 'office-day-on-property', { world });
      expectClean(world);
    });
  });

  test.describe('1280 px, accessibility', () => {
    test.use({ viewport: DESKTOP });

    test('no serious accessibility problems on Today, On Property and the car panel, in both themes', async ({ page }) => {
      const world = await enter(page, server.origin, 'officeCameras');
      await expect(page.getByTestId('today-day')).toBeVisible({ timeout: 30_000 });
      const scan = async (label: string) => {
        for (const theme of ['light', 'dark'] as const) {
          await setTheme(page, theme);
          await settle(page, world);
          const { violations } = await new AxeBuilder({ page }).include('#main-content')
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
          const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
            .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }));
          expect(blocking, `${label} · ${theme}`).toEqual([]);
        }
      };
      await page.getByTestId('day-card').filter({ hasText: 'KMD4821' }).click();
      await expect(page.getByTestId('car-panel')).toBeVisible();
      await scan('Today with the panel');
      await switchButton(page, /^On Property/).click();
      await expect(page.getByTestId('office-on-property')).toBeVisible();
      await scan('On Property with the panel');
      expectClean(world);
    });
  });

  test.describe('390 px', () => {
    test.use({ viewport: PHONE });

    test('a phone opens the car as a full-screen sheet', async ({ page }) => {
      const world = await enter(page, server.origin, 'officeCameras');
      await expect(page.getByTestId('today-day')).toBeVisible({ timeout: 30_000 });
      await shoot(page, 'office-day-today', { world });
      await switchButton(page, /^On Property/).click();
      await expect(page.getByTestId('office-on-property')).toBeVisible();
      await shoot(page, 'office-day-on-property', { world });
      await page.getByTestId('stay-row').first().click();
      const sheet = page.getByTestId('car-sheet');
      await expect(sheet).toBeVisible();
      await expect(sheet.getByTestId('car-panel')).toBeVisible();
      await shoot(page, 'office-day-sheet', { world, fullPage: false });
      await sheet.getByRole('button', { name: 'Close' }).first().click();
      await expect(sheet).toHaveCount(0);
      await expectOfficeRules(page);
      expectClean(world);
    });
  });
});

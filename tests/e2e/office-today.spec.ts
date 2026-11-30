/**
 * The leasing office's Today screen (spec 2026-11-16 Part 1, plan Task 5).
 *
 * Self-contained like agent.spec.ts: builds and serves THIS branch's frontend,
 * starts signed in from a stored session (tests/fixtures/dashboardWorld.ts), and
 * answers every backend, Supabase and edge-function call from the mock world.
 * No backend, no logins, no production data.
 *
 *   office         The Volaire: no camera, NMLD Towing, go-live 2027-01-01, 3 waiting
 *   officeCameras  Mayfield Memorial: a camera, N Style Towing, cars on the property
 *   officeTwo      Fort Mill Townhomes II and The Volaire: Today follows the chosen one
 *   classic        Stevensons keeps the classic page: no Today, no switch
 *
 * Screenshots (1280 and 390 px, light and dark) land in tests/test-results/dash-screens/.
 */
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';
import {
  API_ORIGIN, DESKTOP, OPEN_REQUESTS, PENDING, PHONE, PROPERTIES, WORLD_USE,
  createWorld, enter, problems, setTheme, settle, shoot, type World,
} from '../fixtures/dashboardWorld';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); });
test.afterAll(async () => { await server.close(); });
test.use(WORLD_USE);

const nav = (page: Page) => page.getByRole('tablist', { name: 'Main navigation' }).getByRole('tab');
const today = (page: Page) => page.getByTestId('office-today');
const tile = (page: Page, id: 'onsite' | 'waiting' | 'enforced' | 'cameras') => page.getByTestId(`tile-${id}`);
const switchButton = (page: Page, name: 'Today' | 'Vehicles') => page.getByRole('group', { name: 'Show' }).getByRole('button', { name, exact: true });
const regs = (page: Page) => page.getByTestId('today-registrations');
const needs = (page: Page) => page.getByTestId('today-needs');
const vehicles = (page: Page) => page.getByTestId('office-vehicles');

function expectClean(world: World, allow: Array<RegExp | string> = []) {
  expect(problems(world, allow)).toEqual({ unhandled: [], consoleErrors: [] });
}

/** No amount of money anywhere on the page (CLAUDE.md: office screens never show fees or revenue). */
async function expectNoMoney(page: Page) {
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(/\$\s?\d/);
}

/** The approved count the "Registered vehicles" tile shows: approved long-term + live short-term passes. */
function registeredAt(world: World, propertyId: string) {
  const live = (g: any) => g.status === 'active' && (!g.valid_until || new Date(g.valid_until) > world.now);
  return world.residents.filter((r) => r.property_id === propertyId && r.status === 'approved').length
    + world.guests.filter((g) => g.property_id === propertyId && live(g)).length;
}

test.describe('Office › Today @desktop-only', () => {
  for (const viewport of [DESKTOP, PHONE]) {
    test.describe(`${viewport.width} px`, () => {
      test.use({ viewport });

      test('office with no camera: lands on Today with the three tiles, the registrations and the actions', async ({ page }) => {
        const world = await enter(page, server.origin, 'office');
        await expect(today(page)).toBeVisible({ timeout: 30_000 });
        await expect(nav(page)).toHaveText(['Home', 'Account']);
        // Acting as the tow company is not an office task: no "View as Partner".
        await expect(page.getByRole('button', { name: /View as Partner/ })).toHaveCount(0);
        await expect(page.getByRole('heading', { level: 1, name: PROPERTIES.volaire.name })).toBeVisible();
        await expect(page.getByText('Towing by NMLD Towing')).toBeVisible();
        await expect(switchButton(page, 'Today')).toHaveAttribute('aria-pressed', 'true');
        await expect(switchButton(page, 'Vehicles')).toHaveAttribute('aria-pressed', 'false');
        await expect(page.getByRole('button', { name: 'More', exact: true })).toHaveCount(0);   // More belongs to Vehicles

        // No camera: the first tile never pretends to count cars on the property.
        await expect(tile(page, 'onsite')).toContainText('Registered vehicles');
        await expect(tile(page, 'onsite')).not.toContainText('Cars here');
        await expect(tile(page, 'cameras')).toHaveCount(0);                                     // no camera, no cameras tile
        await expect(page.getByTestId('enforcement-status')).toHaveText('Enforcement starts Jan 1, 2027');
        await expect(tile(page, 'onsite').locator('.ot-tile-n')).toHaveText(String(registeredAt(world, PROPERTIES.volaire.id)));
        await expect(tile(page, 'waiting').locator('.ot-tile-n')).toHaveText('3');
        await expect(tile(page, 'waiting')).toContainText('3 registrations');
        await expect(tile(page, 'waiting')).toHaveClass(/is-waiting/);
        await expect(tile(page, 'enforced').locator('.ot-tile-n')).toHaveText('0');
        await expect(tile(page, 'enforced')).toContainText('Enforcement starts Jan 1, 2027');

        // Oldest first, each with its unit, car, plate and when, in "Needs your answer".
        await expect(needs(page).getByRole('heading', { name: 'Needs your answer' })).toBeVisible();
        await expect(needs(page).getByTestId('needs-count')).toHaveText('3');
        await expect(needs(page).getByTestId('today-boot-requests')).toHaveCount(0);           // none at The Volaire
        const rows = regs(page).locator('.ot-reg');
        await expect(rows).toHaveCount(3);
        await expect(rows.locator('.ot-reg-name')).toHaveText(['Ana Ruiz', 'Marcus Webb', 'Jane Smith']);
        await expect(rows.first()).toContainText('Unit 331');
        await expect(rows.first()).toContainText('TRV0918');
        await expect(rows.first()).toContainText('today 11:10 AM');
        await expect(rows.last()).toContainText('today 1:55 PM');
        await expect(rows.first()).toContainText('Registration');
        // No camera: no "On the property now" grid.
        await expect(page.getByTestId('today-cars')).toHaveCount(0);

        await expect(page.getByRole('button', { name: 'Hold a car' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Request a tow' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Check a plate' })).toHaveAttribute('aria-expanded', 'false');
        await expect(page.getByRole('button', { name: /^2 open requests/ })).toBeVisible();
        await expectNoMoney(page);
        // Presence is never asked for at a property with no camera; the summary is.
        expect(world.calls.some((c) => c.path === '/apartment/passes/presence')).toBe(false);
        expect(world.calls.some((c) => c.path === `/apartment/properties/${PROPERTIES.volaire.id}/summary`)).toBe(true);
        await shoot(page, 'office-today', { world });
        expectClean(world);
      });

      test('office with a camera: Today has no head count, and the cards say when each car came in', async ({ page }) => {
        const world = await enter(page, server.origin, 'officeCameras');
        await expect(today(page)).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText('Towing by N Style Towing')).toBeVisible();                // "LLC" dropped, PR #303's name
        // No "Cars here now" head count at the top (Gabe, 2026-11-30): a missed exit would show.
        await expect(tile(page, 'onsite')).toHaveCount(0);
        await expect(page.locator('.ot-tiles')).not.toContainText(/Cars here/i);
        await expect(tile(page, 'waiting').locator('.ot-tile-n')).toHaveText('2');
        await expect(tile(page, 'waiting')).toContainText('1 boot request · 1 registration');
        await expect(tile(page, 'enforced').locator('.ot-tile-n')).toHaveText('2');            // one tow, one boot since Monday
        await expect(tile(page, 'enforced')).toContainText('Since Monday 12:00 AM');
        await expect(tile(page, 'cameras')).toHaveCount(0);                                     // dashboards never show cameras (2026-11-30)
        await expect(page.locator('.ot-tiles')).not.toContainText(/camera/i);
        await expect(page.getByTestId('enforcement-status')).toHaveText('Enforcement on');
        // Boot requests first, then the registration; the cars on the property below.
        await expect(needs(page).getByTestId('boot-request')).toHaveCount(1);
        await expect(needs(page).getByTestId('boot-request')).toContainText('KMD4821');
        await expect(needs(page).getByTestId('boot-request')).toContainText('No parking pass');
        await expect(needs(page).getByTestId('boot-request')).toContainText('if you do nothing · the car will not be booted');
        await expect(page.getByTestId('today-cars').getByTestId('car-card')).toHaveCount(9);
        await expect(page.getByTestId('today-cars').getByTestId('car-card').first()).toHaveAttribute('data-kind', 'none');
        // Each card says when the car came in, and never how long it has been here.
        await expect(page.getByTestId('today-cars').getByTestId('car-card').first()).toContainText(/Came in /);
        await expect(page.getByTestId('today-cars')).not.toContainText(/\bHere \d/);
        await expect(page.locator('body')).not.toContainText(/\b(residents?|visitors?)\b/i);
        await expect(tile(page, 'enforced')).not.toContainText('Enforcement starts');         // went live Nov 3
        await expect(regs(page).locator('.ot-reg-name')).toHaveText(['Hannah Lee']);
        await expect(page.getByRole('button', { name: /open request/ })).toHaveCount(0);       // Mayfield has none open
        await expectNoMoney(page);
        await shoot(page, 'office-today-cameras', { world });
        expectClean(world);
      });

      test('Check a plate answers in words, and Vehicles is the Passes screen', async ({ page }) => {
        const world = await enter(page, server.origin, 'office');
        await expect(today(page)).toBeVisible({ timeout: 30_000 });
        await page.getByRole('button', { name: 'Check a plate' }).click();
        const input = page.getByLabel('Plate', { exact: true });
        await expect(input).toBeFocused();
        await input.fill('hjr-2204');
        await page.getByRole('button', { name: 'Check', exact: true }).click();
        const result = page.getByTestId('plate-result');
        await expect(result).toContainText('Registered');
        await expect(result).toContainText('Unit 102 · blue Hyundai Sonata');
        await expect(result).not.toContainText('Resident');
        await shoot(page, 'office-today-check', { world });

        await switchButton(page, 'Vehicles').click();
        await expect(vehicles(page)).toBeVisible();
        await expect(switchButton(page, 'Vehicles')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByRole('button', { name: 'More', exact: true })).toBeVisible();
        await expect(page.getByTestId('enforcement-status')).toHaveCount(0);                    // the status line is Today's
        // No camera yet: the one camera line, then the registered vehicles Today's first tile counts.
        await expect(page.getByText('Once LotLogic installs a camera here')).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Registered vehicles' })).toBeVisible();
        await expect(page.locator('.ot-nocam .pq-segment[aria-pressed="true"]')).toContainText('Approved');
        await expect(page.locator('.ot-nocam .pq-segment[aria-pressed="true"]')).toContainText(`(${registeredAt(world, PROPERTIES.volaire.id)})`);
        expect(new URL(page.url()).search).toBe('');                                       // the embedded list never writes ?status=
        await shoot(page, 'office-vehicles', { world });
        await switchButton(page, 'Today').click();
        await expect(today(page)).toBeVisible();
        expectClean(world);
      });
    });
  }

  // The states a reviewer needs to see, at both widths and in both themes.
  for (const viewport of [DESKTOP, PHONE]) {
    test.describe(`states at ${viewport.width} px`, () => {
      test.use({ viewport });

      test('Deny sheet, Not registered, Hold composer, Nothing waiting, a failed load', async ({ page }) => {
        const world = await enter(page, server.origin, 'office');
        await expect(regs(page).locator('.ot-reg')).toHaveCount(3, { timeout: 30_000 });

        await regs(page).locator('.ot-reg', { hasText: 'Marcus Webb' }).getByRole('button', { name: `Deny ${PENDING[1].plate}` }).click();
        await expect(page.getByRole('dialog', { name: 'Deny this request?' })).toBeVisible();
        await shoot(page, 'office-today-deny', { world, fullPage: false });
        await page.getByRole('dialog', { name: 'Deny this request?' }).getByRole('button', { name: 'Cancel' }).click();
        await expect(page.getByRole('dialog', { name: 'Deny this request?' })).toHaveCount(0);

        await page.getByRole('button', { name: 'Check a plate' }).click();
        await page.getByLabel('Plate', { exact: true }).fill('ZZZ 999');
        await page.getByRole('button', { name: 'Check', exact: true }).click();
        await expect(page.getByTestId('plate-result')).toContainText('Not registered');
        const act = page.getByTestId('plate-result').getByRole('button', { name: 'Request a tow' });
        expect((await act.boundingBox())!.height).toBeGreaterThanOrEqual(44);               // a 44 px target
        await shoot(page, 'office-today-notreg', { world });

        await page.getByRole('button', { name: 'Hold a car' }).click();
        await expect(page.locator('#req-plate')).toBeFocused();
        await shoot(page, 'office-today-hold', { world });

        await switchButton(page, 'Today').click();
        for (const name of ['Jane Smith', 'Marcus Webb', 'Ana Ruiz']) {
          await regs(page).locator('.ot-reg', { hasText: name }).getByRole('button', { name: /^Approve/ }).click();
        }
        await expect(needs(page).getByText('Nothing waiting.')).toBeVisible();
        await shoot(page, 'office-today-nothing', { world });
        await settle(page, world);
        expectClean(world);
      });

      test('a failed load shows dashes', async ({ page }) => {
        const world = createWorld('officeCameras');
        world.overrides.push(
          { method: 'GET', url: /\/apartment\/properties\/[^/]+\/summary$/, respond: () => ({ status: 500, json: { detail: 'boom' } }) },
          { method: 'GET', url: /\/apartment\/passes\/presence\?/, respond: () => ({ status: 500, json: { detail: 'boom' } }) },
        );
        await enter(page, server.origin, world);
        await expect(tile(page, 'enforced').locator('.ot-tile-n')).toContainText('—', { timeout: 30_000 });
        await shoot(page, 'office-today-failed', { world });
        expectClean(world, ['500 (Internal Server Error)']);
      });
    });
  }

  test.describe('behaviour', () => {
    test.use({ viewport: DESKTOP });

    test('Approve and Deny on a row post to the queue\'s own routes and the tile follows', async ({ page }) => {
      const world = await enter(page, server.origin, 'office');
      await expect(regs(page).locator('.ot-reg')).toHaveCount(3, { timeout: 30_000 });
      const jane = regs(page).locator('.ot-reg', { hasText: 'Jane Smith' });
      const approve = page.waitForRequest((r) => r.method() === 'POST' && r.url() === `${API_ORIGIN}/apartment/passes/resident/${PENDING[0].id}/approve`);
      await jane.getByRole('button', { name: `Approve ${PENDING[0].plate}` }).click();
      await approve;
      await expect(regs(page).locator('.ot-reg')).toHaveCount(2);
      await expect(tile(page, 'waiting').locator('.ot-tile-n')).toHaveText('2');
      await expect(page.getByText(`Approved: ${PENDING[0].plate} · Unit 214`).first()).toBeVisible();

      // Deny asks for a reason exactly as the queue does.
      await regs(page).locator('.ot-reg', { hasText: 'Marcus Webb' }).getByRole('button', { name: `Deny ${PENDING[1].plate}` }).click();
      const sheet = page.getByRole('dialog', { name: 'Deny this request?' });
      await expect(sheet).toBeVisible();
      await sheet.getByLabel('A document is missing').check();
      const reject = page.waitForRequest((r) => r.method() === 'POST' && r.url() === `${API_ORIGIN}/apartment/passes/resident/${PENDING[1].id}/reject`);
      await sheet.getByRole('button', { name: /^Deny/ }).click();
      expect((await reject).postDataJSON()).toMatchObject({ reason: expect.stringContaining('document was missing') });
      await expect(sheet).toHaveCount(0);
      await expect(regs(page).locator('.ot-reg-name')).toHaveText(['Ana Ruiz']);
      await expect(tile(page, 'waiting').locator('.ot-tile-n')).toHaveText('1');

      await regs(page).locator('.ot-reg').getByRole('button', { name: /^Approve/ }).click();
      await expect(needs(page).getByText('Nothing waiting.')).toBeVisible();
      await expect(tile(page, 'waiting').locator('.ot-tile-n')).toHaveText('0');
      await expect(tile(page, 'waiting')).not.toHaveClass(/is-waiting/);
      expect(new URL(page.url()).search).toBe('');                                         // the Today card never writes ?status=&q=
      await settle(page, world);
      expectClean(world);
    });

    test('a registration\'s photo opens its documents; Back returns to Today', async ({ page }) => {
      const world = await enter(page, server.origin, 'office');
      await expect(regs(page).locator('.ot-reg')).toHaveCount(3, { timeout: 30_000 });
      await page.getByRole('button', { name: `Open the documents for ${PENDING[2].plate}` }).click();
      await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
      await expect(regs(page)).toHaveCount(0);
      await page.goBack();
      await expect(regs(page).locator('.ot-reg')).toHaveCount(3);
      await settle(page, world);
      expectClean(world);
    });

    test('proof of insurance: where the property asks for it, the documents show it beside what it should prove', async ({ page }) => {
      // Kingspark Flats / West Side Flats (2026-11-30): properties.require_insurance on. One
      // request sent its proof of insurance, the others did not.
      const world = createWorld('office');
      const volaire = world.tables.properties.find((p: any) => p.id === PROPERTIES.volaire.id)!;
      volaire.require_insurance = true;
      const insured = world.residents.find((r) => r.plate_text === PENDING[2].plate)!;
      insured.has_insurance = true;
      await enter(page, server.origin, world);
      await expect(regs(page).locator('.ot-reg')).toHaveCount(3, { timeout: 30_000 });
      await page.getByRole('button', { name: `Open the documents for ${PENDING[2].plate}` }).click();
      await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
      const card = page.locator('.pq-card').filter({ has: page.getByRole('heading', { name: 'Proof of insurance', exact: true }) });
      await expect(card).toHaveCount(1);
      await expect(card).toContainText(`Should name ${PENDING[2].name}`);
      await expect(card).toContainText(`Should show ${PROPERTIES.volaire.address}, unit ${PENDING[2].unit}`);
      await expect(card.getByRole('img', { name: `Proof of insurance for ${PENDING[2].plate}` })).toBeVisible();
      expect(world.calls.some((c: any) => /\/apartment\/docs\/resident\/[^/]+\/insurance$/.test(String(c.path ?? c.url ?? c))), 'fetched through the scoped docs proxy').toBe(true);
      await page.goBack();
      await expect(regs(page).locator('.ot-reg')).toHaveCount(3);
      await page.getByRole('button', { name: `Open the documents for ${PENDING[0].plate}` }).click();
      const missing = page.locator('.pq-card').filter({ has: page.getByRole('heading', { name: 'Proof of insurance', exact: true }) });
      await expect(missing).toContainText('Not provided');
      await page.goBack();
      await expect(regs(page).locator('.ot-reg')).toHaveCount(3);

      // The address check has its own deny reason, after the name reason.
      await page.getByRole('button', { name: `Deny ${PENDING[2].plate}` }).click();
      const sheet = page.getByRole('dialog', { name: 'Deny this request?' });
      await expect(sheet).toBeVisible();
      await expect(sheet.locator('.pq-reason')).toHaveText([
        'A document is missing', 'A document is unreadable or cut off', "The name on the documents doesn't match the lease",
        "The proof of insurance doesn't show the address here", "The plate in the photo doesn't match the plate entered",
        "You're not listed as a leaseholder for this unit", 'This unit already has the maximum number of vehicles', 'Other (explain)',
      ]);
      await sheet.getByLabel("The proof of insurance doesn't show the address here").check();
      const reject = page.waitForRequest((r) => r.method() === 'POST' && r.url() === `${API_ORIGIN}/apartment/passes/resident/${PENDING[2].id}/reject`);
      await sheet.getByRole('button', { name: /^Deny/ }).click();
      expect((await reject).postDataJSON()).toMatchObject({ reason: expect.stringContaining("Your proof of insurance doesn't show your address at this property") });
      await expect(sheet).toHaveCount(0);
      await settle(page, world);
      expectClean(world);
    });

    test('proof of insurance: a property that does not ask for it shows no insurance card', async ({ page }) => {
      const world = await enter(page, server.origin, 'office');
      await expect(regs(page).locator('.ot-reg')).toHaveCount(3, { timeout: 30_000 });
      await page.getByRole('button', { name: `Open the documents for ${PENDING[2].plate}` }).click();
      await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Registration', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Proof of insurance', exact: true })).toHaveCount(0);
      await page.goBack();
      await page.getByRole('button', { name: `Deny ${PENDING[2].plate}` }).click();
      const sheet = page.getByRole('dialog', { name: 'Deny this request?' });
      await expect(sheet.locator('.pq-reason')).toHaveCount(7);
      await expect(sheet.getByText("The proof of insurance doesn't show the address here")).toHaveCount(0);
      await sheet.getByRole('button', { name: 'Cancel' }).click();
      await settle(page, world);
      expectClean(world);
    });

    test('every plate verdict has a word', async ({ page }) => {
      const world = await enter(page, server.origin, 'office');
      await expect(today(page)).toBeVisible({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Check a plate' }).click();
      const input = page.getByLabel('Plate', { exact: true });
      const result = page.getByTestId('plate-result');
      const check = async (plate: string) => { await input.fill(plate); await page.getByRole('button', { name: 'Check', exact: true }).click(); };

      await check('ZZZ 999');
      await expect(result).toContainText('Not registered');
      await expect(result).toContainText('No parking pass at The Volaire.');
      await check(PENDING[0].plateTyped);                                                  // "ABC 1234" matches ABC1234
      await expect(result).toContainText('Waiting for approval');
      await check(OPEN_REQUESTS.hold.plate);
      await expect(result).toContainText('On hold');
      await expect(result).toContainText(`Hold ${OPEN_REQUESTS.hold.ref}`);
      await check('GST 7120');
      await expect(result).toContainText('Parking pass');
      await expect(result).toContainText('Unit 205');
      await expect(result).not.toContainText(/visitor|visiting/i);
      await check('GST9008');                                                              // a short-term pass that ended
      await expect(result).toContainText('Not registered');

      // "Request a tow" from a Not registered answer opens the composer with the plate.
      await check('ZZZ 999');
      await result.getByRole('button', { name: 'Request a tow' }).click();
      await expect(page.getByTestId('pd-section-chips')).toBeVisible();
      await expect(page.locator('.req-plate-input').first()).toHaveValue('ZZZ 999');
      await expect(switchButton(page, 'Vehicles')).toHaveAttribute('aria-pressed', 'true');
      await settle(page, world);
      expectClean(world);
    });

    test('Hold a car, Request a tow and See all open Requests', async ({ page }) => {
      const world = await enter(page, server.origin, 'office');
      await expect(today(page)).toBeVisible({ timeout: 30_000 });
      const kind = (name: 'Hold' | 'Tow' | 'Photo') => page.getByRole('group', { name: 'What are you asking for?' }).getByRole('button', { name, exact: true });
      const plate = page.locator('#req-plate');

      // Hold a car: the composer on Hold, the plate empty and ready.
      await page.getByRole('button', { name: 'Hold a car' }).click();
      await expect(page.getByText(OPEN_REQUESTS.hold.ref)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeVisible();   // the More menu is open
      await expect(kind('Hold')).toHaveAttribute('aria-pressed', 'true');
      await expect(kind('Tow')).toHaveAttribute('aria-pressed', 'false');
      await expect(plate).toHaveValue('');
      await expect(plate).toBeFocused();

      // Switch the composer away, so the next prefill has to set Tow itself.
      await kind('Photo').click();
      await switchButton(page, 'Today').click();
      await page.getByRole('button', { name: /^2 open requests/ }).click();
      await expect(page.getByText(OPEN_REQUESTS.tow.ref)).toBeVisible();

      // Request a tow: the composer on Tow, the plate empty.
      await switchButton(page, 'Today').click();
      await expect(page.locator('#req-plate')).toHaveCount(0);                              // Today has no composer
      await page.getByRole('button', { name: 'Request a tow' }).click();
      await expect(page.getByText(OPEN_REQUESTS.tow.ref)).toBeVisible();
      await expect(kind('Tow')).toHaveAttribute('aria-pressed', 'true');
      await expect(kind('Hold')).toHaveAttribute('aria-pressed', 'false');
      await expect(plate).toHaveValue('');
      await settle(page, world);
      expectClean(world);
    });

    test('no camera: the Registered vehicles tile opens the list on Vehicles', async ({ page, context }) => {
      const world = await enter(page, server.origin, 'office');
      await expect(today(page)).toBeVisible({ timeout: 30_000 });
      await tile(page, 'onsite').getByRole('button', { name: /Registered vehicles/ }).click();
      await expect(vehicles(page)).toBeVisible();
      await expect(switchButton(page, 'Vehicles')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('heading', { name: 'Registered vehicles' })).toBeVisible();
      // With a camera the tile counts cars, and is not a button.
      await settle(page, world);
      const other = await context.newPage();
      const cams = await enter(other, server.origin, 'officeCameras');
      await expect(today(other)).toBeVisible({ timeout: 30_000 });
      await expect(tile(other, 'onsite').getByRole('button')).toHaveCount(0);
      await settle(other, cams);
      expectClean(world);
      expectClean(cams);
    });

    test('the summary failed: the go-live notice still shows, from the property itself', async ({ page }) => {
      const world = createWorld('office');
      world.overrides.push({ method: 'GET', url: /\/apartment\/properties\/[^/]+\/summary$/, respond: () => ({ status: 500, json: { detail: 'boom' } }) });
      await enter(page, server.origin, world);
      await expect(today(page)).toBeVisible({ timeout: 30_000 });
      await expect(tile(page, 'enforced').locator('.ot-tile-n')).toContainText('—');
      await expect(tile(page, 'enforced')).toContainText('Enforcement starts Jan 1, 2027');
      await settle(page, world);
      expectClean(world, ['500 (Internal Server Error)']);
    });

    test('a number that failed to load is a dash, never 0', async ({ page }) => {
      const world = createWorld('officeCameras');
      world.overrides.push(
        { method: 'GET', url: /\/apartment\/properties\/[^/]+\/summary$/, respond: () => ({ status: 500, json: { detail: 'boom' } }) },
        { method: 'GET', url: /\/apartment\/passes\/presence\?/, respond: () => ({ status: 500, json: { detail: 'boom' } }) },
      );
      await enter(page, server.origin, world);
      await expect(today(page)).toBeVisible({ timeout: 30_000 });
      await expect(tile(page, 'onsite')).toHaveCount(0);
      await expect(tile(page, 'enforced').locator('.ot-tile-n')).toContainText('—');
      await expect(tile(page, 'waiting').locator('.ot-tile-n')).toHaveText('2');             // the queue and the boot requests loaded
      // Never "nobody is here" for a load that failed.
      await expect(page.getByTestId('today-cars')).toContainText('This is not "nobody is here"');
      await settle(page, world);
      expectClean(world, ['500 (Internal Server Error)']);
    });

    test('a new visit opens on Today, even for an office that last looked at Passes; a refresh keeps its place', async ({ page, context }) => {
      // What every office stored before Today existed.
      await page.addInitScript(() => localStorage.setItem('lotlogic_pd_section:apartment', 'passes'));
      const world = await enter(page, server.origin, 'office');
      await expect(today(page)).toBeVisible({ timeout: 30_000 });
      await switchButton(page, 'Vehicles').click();
      await expect(vehicles(page)).toBeVisible();
      await page.reload();
      await expect(vehicles(page)).toBeVisible({ timeout: 30_000 });   // same tab: still on Vehicles
      await expect(switchButton(page, 'Vehicles')).toHaveAttribute('aria-pressed', 'true');

      const next = await context.newPage();                                             // a new visit: Today again
      await enter(next, server.origin, world);
      await expect(today(next)).toBeVisible({ timeout: 30_000 });
      await settle(page, world);
      expectClean(world);
    });

    test('two properties: Today follows the property chosen, not the first one', async ({ page }) => {
      const world = await enter(page, server.origin, 'officeTwo');
      await expect(nav(page)).toHaveText(['Properties', 'Account'], { timeout: 30_000 });
      await page.locator('article', { hasText: PROPERTIES.volaire.name }).getByRole('button', { name: /View property/ }).click();
      await expect(today(page)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole('heading', { level: 1, name: PROPERTIES.volaire.name })).toBeVisible();
      await expect(tile(page, 'waiting').locator('.ot-tile-n')).toHaveText('3');
      expect(world.calls.some((c) => c.path === `/apartment/properties/${PROPERTIES.volaire.id}/summary`)).toBe(true);
      expect(world.calls.some((c) => c.path === `/apartment/properties/${PROPERTIES.fortMill.id}/summary`)).toBe(false);
      await settle(page, world);
      expectClean(world);
    });

    test('classic: Stevensons keeps its page, with no Today and no switch', async ({ page }) => {
      const world = await enter(page, server.origin, 'classic');
      await expect(nav(page)).toHaveText(['Lots', 'Analytics', 'Tow truck', 'Account'], { timeout: 30_000 });
      await page.getByText('View property').click();
      await expect(page.getByTestId('pd-section-chips')).toBeVisible({ timeout: 30_000 });
      await expect(today(page)).toHaveCount(0);
      await expect(page.getByRole('group', { name: 'Show' })).toHaveCount(0);
      await settle(page, world);
      expectClean(world);
    });
  });
});

// ── Office dashboard redesign (2026-11-30): boot requests, the photo viewer, the cards, Vehicles ──
test.describe('Office › redesign @desktop-only', () => {
  const bootCard = (page: Page) => needs(page).getByTestId('boot-request');
  const viewer = (page: Page) => page.getByTestId('photo-viewer');

  test.describe('desktop', () => {
    test.use({ viewport: DESKTOP });

    test('a boot request: photos full screen, then Approve boot asks once and posts the answer', async ({ page }) => {
      const world = await enter(page, server.origin, 'officeCameras');
      await expect(bootCard(page)).toHaveCount(1, { timeout: 30_000 });
      await expect(bootCard(page)).toContainText('Black Altima across two spaces by building C.');
      await expect(bootCard(page)).toContainText('by Victor');

      // The photo is a button; the viewer counts ours and the camera's, moves with the keys and the arrows.
      const open = bootCard(page).getByRole('button', { name: 'Open the 3 photos of KMD4821 full screen' });
      await open.click();
      await expect(viewer(page)).toBeVisible();
      await expect(viewer(page).getByRole('heading', { name: 'KMD4821' })).toBeVisible();
      await expect(page.getByTestId('photo-viewer-count')).toContainText('Photo 1 of 3');
      await expect(viewer(page)).toContainText('Photo from our boot team');
      await page.keyboard.press('ArrowRight');
      await expect(page.getByTestId('photo-viewer-count')).toContainText('Photo 2 of 3');
      await viewer(page).getByRole('button', { name: 'Next photo' }).click();
      await expect(page.getByTestId('photo-viewer-count')).toContainText('Photo 3 of 3');
      await expect(viewer(page)).toContainText('Seen ');
      await expect(viewer(page)).not.toContainText(/camera/i);                                 // when it was seen, never which camera
      await page.keyboard.press('ArrowRight');                                                // round to the first
      await expect(page.getByTestId('photo-viewer-count')).toContainText('Photo 1 of 3');
      await page.keyboard.press('ArrowLeft');
      await expect(page.getByTestId('photo-viewer-count')).toContainText('Photo 3 of 3');
      await shoot(page, 'office-viewer-boot', { world, fullPage: false });
      await page.keyboard.press('Escape');
      await expect(viewer(page)).toHaveCount(0);
      await expect(open).toBeFocused();                                                       // focus goes back to the photo
      // The photos came through the Bearer-fetched backend route.
      expect(world.calls.some((c) => c.path === `/boot-approvals/${world.bootRequests[0].id}/photos/0`)).toBe(true);

      await bootCard(page).getByRole('button', { name: 'Approve boot' }).click();
      const sheet = page.getByRole('dialog', { name: 'Approve the boot for KMD4821?' });
      await expect(sheet).toBeVisible();
      await expect(sheet).toContainText('Our boot team may boot KMD4821 at Mayfield Memorial');
      await shoot(page, 'office-boot-confirm', { world, fullPage: false });
      expect(world.calls.some((c) => c.path.endsWith('/decide'))).toBe(false);                // nothing sent before the confirm
      const decide = page.waitForRequest((r) => r.method() === 'POST' && r.url() === `${API_ORIGIN}/boot-approvals/${world.bootRequests[0].id}/decide`);
      await sheet.getByRole('button', { name: 'Approve boot' }).click();
      expect((await decide).postDataJSON()).toEqual({ decision: 'approve' });
      await expect(sheet).toHaveCount(0);
      await expect(bootCard(page)).toHaveCount(0);
      await expect(needs(page)).toContainText('Approved. Our boot team may boot KMD4821.');
      await expect(tile(page, 'waiting').locator('.ot-tile-n')).toHaveText('1');
      await expect(page.locator('body')).not.toContainText(/\$\s?\d/);
      await settle(page, world);
      expectClean(world);
    });

    test('Deny with a note; a viewer of the property sees the request without the buttons', async ({ page, context }) => {
      const world = await enter(page, server.origin, 'officeCameras');
      await expect(bootCard(page)).toHaveCount(1, { timeout: 30_000 });
      await bootCard(page).getByRole('button', { name: 'Deny' }).click();
      const sheet = page.getByRole('dialog', { name: 'Deny the boot for KMD4821?' });
      // Typed key by key, as on a phone: every keystroke re-renders the sheet, and focus must stay put.
      const noteBox = sheet.getByLabel('Note for our boot team (optional)');
      await noteBox.click();
      await noteBox.pressSequentially('That is the new tenant in C-204.');
      await expect(noteBox).toBeFocused();
      await expect(noteBox).toHaveValue('That is the new tenant in C-204.');
      await expect(sheet).toBeVisible();
      const decide = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/decide'));
      await sheet.getByRole('button', { name: 'Deny', exact: true }).click();
      expect((await decide).postDataJSON()).toEqual({ decision: 'deny', note: 'That is the new tenant in C-204.' });
      await expect(needs(page)).toContainText('Denied. KMD4821 will not be booted.');
      await settle(page, world);
      expectClean(world);

      const viewerWorld = createWorld('officeCameras');
      viewerWorld.authMe.properties = viewerWorld.authMe.properties.map((p: any) => ({ ...p, role: 'viewer' }));
      const other = await context.newPage();
      await enter(other, server.origin, viewerWorld);
      await expect(bootCard(other)).toHaveCount(1, { timeout: 30_000 });
      await expect(bootCard(other).getByRole('button', { name: 'Approve boot' })).toHaveCount(0);
      await expect(bootCard(other)).toContainText('An admin or manager of the property answers this.');
      await settle(other, viewerWorld);
      expectClean(viewerWorld);
    });

    test('answered by email first: the dashboard says what is true, never flips', async ({ page }) => {
      const world = await enter(page, server.origin, 'officeCameras');
      await expect(bootCard(page)).toHaveCount(1, { timeout: 30_000 });
      // Kurt denied it from the email while the page was open.
      Object.assign(world.bootRequests[0], { status: 'denied', decided_via: 'email' });
      await bootCard(page).getByRole('button', { name: 'Approve boot' }).click();
      await page.getByRole('dialog', { name: /Approve the boot/ }).getByRole('button', { name: 'Approve boot' }).click();
      await expect(needs(page)).toContainText('Already denied by email. KMD4821 will not be booted.');
      expect(world.bootRequests[0].status).toBe('denied');
      await settle(page, world);
      expectClean(world);
    });

    for (const route of ['missing', 'error'] as const) {
      test(`the boot request route ${route === 'missing' ? 'not deployed (404)' : 'failing (500)'}: the section hides quietly, Today works`, async ({ page }) => {
        const world = createWorld('officeCameras');
        world.bootRoute = route;
        await enter(page, server.origin, world);
        await expect(today(page)).toBeVisible({ timeout: 30_000 });
        await expect(regs(page).locator('.ot-reg')).toHaveCount(1);
        await expect(tile(page, 'waiting').locator('.ot-tile-n')).toHaveText('1');            // registrations only
        await expect(tile(page, 'waiting')).toContainText('1 registration');
        await expect(needs(page).getByTestId('boot-request')).toHaveCount(0);
        await expect(page.getByTestId('today-cars').getByTestId('car-card')).toHaveCount(9);
        await settle(page, world);
        expectClean(world, [route === 'missing' ? '404 (Not Found)' : '500 (Internal Server Error)']);
      });
    }

    test('the cars on the property: filter chips, plate or unit search, and a photo opens full screen', async ({ page }) => {
      const world = await enter(page, server.origin, 'officeCameras');
      const cars = page.getByTestId('today-cars');
      await expect(cars.getByTestId('car-card')).toHaveCount(9, { timeout: 30_000 });
      const filter = cars.getByRole('group', { name: 'Filter' });
      await expect(filter.getByRole('button', { name: /^All 9$/ })).toHaveAttribute('aria-pressed', 'true');
      await filter.getByRole('button', { name: /^No pass/ }).click();
      const none = await cars.getByTestId('car-card').count();
      expect(none).toBeGreaterThan(0);
      for (let i = 0; i < none; i++) await expect(cars.getByTestId('car-card').nth(i)).toHaveAttribute('data-kind', 'none');
      // The car with a boot request says so.
      await expect(cars.getByTestId('car-card').filter({ hasText: 'KMD4821' })).toContainText(/boot request waiting for you/i);
      await filter.getByRole('button', { name: /^All/ }).click();
      await cars.getByRole('searchbox', { name: 'Find a plate or unit' }).fill('mma-10');
      await expect(cars.getByTestId('car-card')).toHaveCount(1);
      await expect(cars.getByTestId('car-card')).toContainText('MMA1021');
      await cars.getByRole('searchbox', { name: 'Find a plate or unit' }).fill('');
      await shoot(page, 'office-today-cars', { world });

      await cars.getByRole('button', { name: 'Open the photo of HBT2290 full screen' }).click();
      await expect(viewer(page)).toBeVisible();
      await expect(viewer(page).getByRole('heading', { name: 'HBT2290' })).toBeVisible();
      await expect(page.getByTestId('photo-viewer-count')).toContainText('of 9');
      await expect(viewer(page)).toContainText('Seen ');
      await expect(viewer(page)).not.toContainText('Mayfield Entrance');                    // never which camera
      await viewer(page).getByRole('button', { name: 'Close' }).click();
      await expect(viewer(page)).toHaveCount(0);
      await expect(cars.getByRole('button', { name: 'Open the photo of HBT2290 full screen' })).toBeFocused();
      await settle(page, world);
      expectClean(world);
    });

    test('Vehicles: grouped by what needs action, a card opens the details beside the list', async ({ page }) => {
      const world = await enter(page, server.origin, 'officeCameras');
      await expect(today(page)).toBeVisible({ timeout: 30_000 });
      await switchButton(page, 'Vehicles').click();
      await expect(vehicles(page)).toBeVisible();
      await expect(page.getByTestId('vehicles-group-none')).toContainText('No parking pass ·');
      await expect(page.getByTestId('vehicles-group-pass')).toContainText('Parking pass ·');
      await expect(vehicles(page).getByRole('complementary', { name: 'Selected car' })).toContainText('Pick a car');
      await page.getByTestId('vehicles-group-none').getByRole('button', { name: /^HBT2290/ }).click();
      const panel = page.getByTestId('vehicle-panel');
      await expect(panel).toBeVisible();
      await expect(panel.getByRole('heading', { name: 'HBT2290' })).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Hold this car' })).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Request a tow' })).toBeVisible();
      await expect(panel.getByTestId('plate-timeline')).toBeVisible();
      await shoot(page, 'office-vehicles-panel', { world });
      // The List view keeps the groups.
      await vehicles(page).getByRole('group', { name: 'Show as' }).getByRole('button', { name: 'List' }).click();
      await expect(page.getByTestId('vehicles-group-none').locator('.oc-card.is-list').first()).toBeVisible();
      // Search by the car.
      await vehicles(page).getByRole('searchbox', { name: 'Find a plate, unit or car' }).fill('transit');
      await expect(vehicles(page).getByTestId('car-card')).toHaveCount(1);
      // Request a tow from the panel opens the composer with the plate.
      await panel.getByRole('button', { name: 'Request a tow' }).click();
      await expect(page.locator('.req-plate-input').first()).toHaveValue('HBT2290');
      await settle(page, world);
      expectClean(world);
    });
    test('no serious accessibility problems on Today, the viewer, the confirm sheet and Vehicles, in both themes', async ({ page }) => {
      const world = await enter(page, server.origin, 'officeCameras');
      await expect(bootCard(page)).toHaveCount(1, { timeout: 30_000 });
      const scan = async (label: string, include: string) => {
        for (const theme of ['light', 'dark'] as const) {
          await setTheme(page, theme);
          await settle(page, world);
          const { violations } = await new AxeBuilder({ page }).include(include)
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
          const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
            .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }));
          expect(blocking, `${label} · ${theme}`).toEqual([]);
        }
      };
      await scan('Today', '#main-content');
      await bootCard(page).getByRole('button', { name: /Open the 3 photos/ }).click();
      await scan('viewer', '[data-testid="photo-viewer"]');
      await page.keyboard.press('Escape');
      await bootCard(page).getByRole('button', { name: 'Approve boot' }).click();
      await scan('confirm', '[role="dialog"]');
      await page.getByRole('dialog').getByRole('button', { name: 'Go back' }).click();
      await switchButton(page, 'Vehicles').click();
      await page.getByTestId('vehicles-group-none').getByRole('button', { name: /^HBT2290/ }).click();
      await expect(page.getByTestId('vehicle-panel')).toBeVisible();
      await scan('Vehicles', '#main-content');
      expectClean(world);
    });
  });

  test.describe('phone', () => {
    test.use({ viewport: PHONE });

    test('390 px: Today and Vehicles fit, the viewer works with a swipe', async ({ page }) => {
      const world = await enter(page, server.origin, 'officeCameras');
      await expect(bootCard(page)).toHaveCount(1, { timeout: 30_000 });
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width).toBeLessThanOrEqual(PHONE.width);
      await shoot(page, 'office-today-phone', { world });
      await bootCard(page).getByRole('button', { name: /Open the 3 photos/ }).click();
      await expect(page.getByTestId('photo-viewer-count')).toContainText('Photo 1 of 3');
      const stage = page.getByTestId('photo-viewer-stage');
      const box = (await stage.boundingBox())!;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width - 40, y);
      await page.mouse.down();
      await page.mouse.move(box.x + 40, y, { steps: 6 });
      await page.mouse.up();
      await expect(page.getByTestId('photo-viewer-count')).toContainText('Photo 2 of 3');
      await shoot(page, 'office-viewer-phone', { world, fullPage: false });
      await page.keyboard.press('Escape');

      await switchButton(page, 'Vehicles').click();
      await expect(vehicles(page)).toBeVisible();
      await page.getByTestId('vehicles-group-none').getByRole('button', { name: /^HBT2290/ }).click();
      await expect(page.getByTestId('vehicles-group-none').getByTestId('vehicle-panel')).toBeVisible();   // under its group
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
      await shoot(page, 'office-vehicles-phone', { world });
      await settle(page, world);
      expectClean(world);
    });
  });
});

/**
 * LotLogic's own screen at an apartment (Gabe, 2026-11-30: "I want the office redesign for our side as
 * well" → "Office screen is our page"): a platform admin, not in "View as Partner", lands on the same
 * Today | Vehicles the leasing office sees, with LotLogic's places behind More beside the switch:
 * Settings, Plate reads to check, Tow notices not sent, Requests, Parking passes, History and Send a boot
 * request. No cameras anywhere on it (Gabe, 2026-11-30: "dont want cameras on there"). Boot requests are
 * answered by the property office only, so LotLogic's Today shows them waiting on the office.
 * docs/property-page.md and docs/office-screen.md say who gets what.
 *
 * Self-contained like property-page.spec.ts: builds and serves THIS branch's frontend, starts signed in
 * from a stored session (tests/fixtures/dashboardWorld.ts) and answers every call from the mock world.
 * No backend, no logins, no production data. Screenshots land in tests/test-results/dash-screens/.
 *
 *   Mayfield Memorial  cameras, cars on the property, a pending boot request (KMD4821)
 *   The Volaire        no camera, three registrations waiting, an open hold and tow
 */
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';
import {
  API_ORIGIN, DESKTOP, OPEN_REQUESTS, PENDING, PHONE, PHOTO_ORIGIN, PROPERTIES, WORLD_USE,
  SHOTS_DIR, createWorld, enter, problems, setTheme, settle, shoot, type World,
} from '../fixtures/dashboardWorld';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); });
test.afterAll(async () => { await server.close(); });
test.use(WORLD_USE);

const MAYFIELD = PROPERTIES.mayfield;
const VOLAIRE = PROPERTIES.volaire;

const screen = (page: Page) => page.getByTestId('property-office-admin');
const today = (page: Page) => page.getByTestId('office-today');
// The second tab is On Property (spec 2026-12-02); its id stays `pp-tab-vehicles`.
const vehicles = (page: Page) => page.getByTestId('office-on-property');
const dayCards = (page: Page) => page.getByTestId('today-day').getByTestId('day-card');
const needs = (page: Page) => page.getByTestId('today-needs');
const more = (page: Page) => screen(page).locator('.ot-head').getByRole('button', { name: 'More', exact: true });
const menu = (page: Page) => page.getByTestId('pp-more-menu');
const switchTo = (page: Page, id: 'today' | 'vehicles') => page.locator(`#pp-tab-${id}`);

/** The seven places, in More's order: [menu label, panel id]. */
const PLACES = [
  ['Settings', 'settings'],
  ['Plate reads to check', 'review'],
  ['Tow notices not sent', 'stuck'],
  ['Requests', 'requests'],
  ['Parking passes', 'passes'],
  ['History', 'history'],
  ['Send a boot request', 'boots'],
] as const;

// Every car says Resident or Visitor since the day timeline (spec 2026-12-02, the owner's rule):
// those two words are allowed; the old pass words and "guest" / "driver" still are not.
const BANNED = /\b(guests?|permanent|temporary|drivers?|(?:visitor|resident)s?\s+pass(?:es)?)\b/i;
const NO_MONEY = /\$\s?\d|\bfees?\b|\brevenue\b|\bearnings\b|\bbilling\b|\binvoices?\b/i;

function expectClean(world: World, allow: Array<RegExp | string> = []) {
  expect(problems(world, allow)).toEqual({ unhandled: [], consoleErrors: [] });
}
function cameraNames(world: World): string[] {
  const rows = (world.tables.alpr_cameras ?? []) as Array<{ name?: string }>;
  return rows.map((c) => c.name ?? '').filter((n) => n.length > 3);
}
/**
 * "parking pass" only (CLAUDE.md), no camera word or name (Gabe, 2026-11-30), no money. The QR codes'
 * printed links (`/apt/<slug>?role=guest|resident`) are addresses, not words, and are left out.
 */
async function expectWords(page: Page, world: World, where: string) {
  await settle(page, world);
  const text = (await page.locator('#main-content').innerText()).replace(/https?:\/\/\S+/g, '');
  expect(text, where).not.toMatch(BANNED);
  expect(text, where).not.toMatch(/\bcameras?\b/i);
  expect(text, where).not.toMatch(NO_MONEY);
  for (const name of cameraNames(world)) expect(text, where).not.toContain(name);
}
async function expectNoSideScroll(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(0);
}

/** Opens one property the way a platform admin does from a link (Properties' "Open property", an email). */
async function openAsAdmin(page: Page, p = MAYFIELD, query = '', who: 'admin' | World = 'admin') {
  const world = await enter(page, server.origin, who, { path: `/app?property=${p.id}${query}` });
  await expect(screen(page)).toBeVisible({ timeout: 30_000 });
  return world;
}
async function openPlace(page: Page, label: string, id: string) {
  await more(page).click();
  await menu(page).getByRole('button', { name: new RegExp(`^${label}`) }).click();
  await expect(page.getByTestId(`pp-panel-${id}`)).toBeVisible();
}

test.describe('LotLogic\'s screen at an apartment @desktop-only', () => {
  test.describe('1280 px', () => {
    test.use({ viewport: DESKTOP });

    for (const p of [MAYFIELD, VOLAIRE]) {
      test(`${p.name}: lands on Today, On Property works, every More place opens, and no camera, banned word or fee anywhere`, async ({ page }) => {
        const world = await openAsAdmin(page, p);
        // Today, as the office has it: the header, the day (or the setup line), Needs an answer, the actions.
        await expect(today(page)).toBeVisible();
        await expect(page.getByRole('heading', { level: 1, name: p.name })).toBeVisible();
        await expect(switchTo(page, 'today')).toHaveAttribute('aria-pressed', 'true');
        await expect(needs(page).getByRole('heading', { name: 'Needs an answer' })).toBeVisible();
        await expect(page.getByTestId('enforcement-status')).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('[data-testid="property-simple"]')).toHaveCount(0);
        await expect(page.getByTestId('pp-bottom-nav')).toHaveCount(0);
        if (p === MAYFIELD) await expect(dayCards(page).first()).toBeVisible({ timeout: 30_000 });
        else await expect(today(page).getByRole('button', { name: 'Registered vehicles' })).toBeVisible();
        await expectWords(page, world, 'Today');

        // On Property: the cars on one clock and a car's panel; no camera: the registered vehicles.
        await switchTo(page, 'vehicles').click();
        await expect(vehicles(page)).toBeVisible();
        await expect(switchTo(page, 'vehicles')).toHaveAttribute('aria-pressed', 'true');
        if (p === MAYFIELD) {
          await vehicles(page).getByTestId('stay-row').first().click();
          await expect(page.getByTestId('car-panel')).toBeVisible();
        } else {
          await expect(vehicles(page)).toContainText('Cars on the property show here once LotLogic finishes setup.');
          await expect(vehicles(page).locator('.ot-nocam')).toContainText('Registered vehicles', { timeout: 30_000 });
        }
        await expectWords(page, world, 'On Property');

        // More: the seven places, in order, and never cameras.
        await more(page).click();
        await expect(menu(page).getByRole('button')).toHaveText(PLACES.map(([label]) => new RegExp(`^${label}`)));
        await expect(menu(page)).not.toContainText(/camera/i);
        await page.keyboard.press('Escape');

        for (const [label, id] of PLACES) {
          await openPlace(page, label, id);
          const place = page.getByTestId(`pp-panel-${id}`);
          await expect(place.getByRole('heading', { level: 2, name: label })).toBeVisible();
          if (id === 'settings') {
            await expect(place.getByText('Parking rules')).toBeVisible();
            await expect(place.locator('.pd-qr-tile')).toHaveCount(2);
            await expect(place).not.toContainText(/ALPR|Register Camera|\+ Register/);
          }
          if (id === 'passes') {
            await expect(place.getByRole('button', { name: /^Needs review/ })).toBeVisible({ timeout: 30_000 });
            await expect(place.getByTestId('pp-plates')).toBeVisible();
            await place.getByTestId('pp-plates').locator('summary').click();
            await expect(place.getByRole('button', { name: '+ Add' })).toBeVisible();
          }
          if (id === 'history') {
            await expect(page.getByTestId('pp-history')).toBeVisible();
            await expectWords(page, world, 'History › Activity');
            await place.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Visits and busy hours' }).click();
            await expect(page.getByTestId('traffic-source')).toBeVisible({ timeout: 30_000 });
          }
          if (id === 'boots') {
            // The Enforcement tab's sending side, for this property alone: its name, no picker.
            await expect(place.getByTestId('boot-requests')).toBeVisible({ timeout: 30_000 });
            await expect(place.locator('.br-prop-name')).toHaveText(p.name);
            await expect(place.locator('#br-property')).toHaveCount(0);
            await expect(place.getByTestId('br-no-cars')).toBeVisible({ timeout: 30_000 });
          }
          await expectWords(page, world, `More › ${label}`);
          // Back returns to the switch's last screen (On Property).
          await place.getByRole('button', { name: 'Back', exact: true }).click();
          await expect(vehicles(page)).toBeVisible();
        }
        await shoot(page, `admin-office-${p === MAYFIELD ? 'mayfield' : 'volaire'}-vehicles`, { world, themes: ['light'] });
        expectClean(world);
      });
    }

    test('a waiting boot request waits on the office: no Enforce or Do not enforce for LotLogic, and no decide call', async ({ page }) => {
      const world = await openAsAdmin(page, MAYFIELD);
      // KMD4821 is on the property: the request sits in its panel, and the banner points there.
      await expect(page.getByTestId('today-day')).toContainText("KMD4821 is waiting for the office's answer", { timeout: 30_000 });
      await expect(needs(page).getByTestId('boot-request')).toHaveCount(0);
      // The car's card says the same.
      await expect(dayCards(page).filter({ hasText: 'KMD4821' })).toContainText(/Boot request · the office answers by/);
      await page.getByTestId('today-day').getByRole('button', { name: 'See it' }).click();
      const panel = page.getByTestId('car-panel');
      const boot = panel.getByRole('region', { name: 'Boot request' });
      await expect(boot).toContainText('Waiting on the office to answer.');
      await expect(boot.getByRole('button', { name: /enforce/i })).toHaveCount(0);
      // Its photos open in the viewer, which says when, never which camera.
      await panel.getByRole('button', { name: 'Open the photos of KMD4821 full screen' }).click();
      const viewer = page.getByTestId('photo-viewer');
      await expect(viewer).toBeVisible();
      await expect(viewer).not.toContainText(/camera|Entrance/i);
      await page.keyboard.press('Escape');
      await expect(viewer).toHaveCount(0);
      await settle(page, world);
      expect(world.calls.filter((c) => c.method === 'POST' && /\/boot-approvals\/[^/]+\/decide$/.test(c.path))).toEqual([]);
      await shoot(page, 'admin-office-today', { world, themes: ['light'] });
      expectClean(world);
    });

    test('a boot request for a car not on the list waits on the office on its own card', async ({ page }) => {
      const world = createWorld('admin');
      const m = world.presence[MAYFIELD.id];
      m.on_property = m.on_property.filter((r: any) => r.plate !== 'KMD4821');
      m.counts = { ...m.counts, on_property: m.on_property.length };
      await openAsAdmin(page, MAYFIELD, '', world);
      const card = needs(page).getByTestId('boot-request');
      await expect(card).toHaveCount(1, { timeout: 30_000 });
      await expect(card).toContainText('KMD4821');
      await expect(card).toContainText('Waiting on the office to answer.');
      await expect(card).toContainText('if the office does not answer · the car will not be booted');
      await expect(card.getByRole('button', { name: 'Approve boot' })).toHaveCount(0);
      await expect(card.getByRole('button', { name: 'Deny' })).toHaveCount(0);
      await card.getByRole('button', { name: /full screen/ }).first().click();
      const viewer = page.getByTestId('photo-viewer');
      await expect(viewer).toBeVisible();
      await expect(viewer).not.toContainText(/camera|Entrance/i);
      await page.keyboard.press('Escape');
      await expect(viewer).toHaveCount(0);
      await settle(page, world);
      expect(world.calls.filter((c) => c.method === 'POST' && /\/boot-approvals\/[^/]+\/decide$/.test(c.path))).toEqual([]);
      expectClean(world);
    });

    test('Send a boot request: a car seen here has no camera word in any name, and the Enforcement tab\'s remembered property stays', async ({ page }) => {
      const world = createWorld('admin');
      const at = (minAgo: number) => new Date(world.now.getTime() - minAgo * 60_000).toISOString();
      world.overrides.push({
        method: 'GET',
        url: /\/boot-approvals\/candidates\?/,
        respond: () => ({ json: { candidates: [{
          plate: 'PNX4821', normalized_plate: 'PNX4821', session_id: 's-pnx', first_seen_at: at(130), last_seen_at: at(4),
          camera_photo_url: `${PHOTO_ORIGIN}/plate/pnx4821.svg`, status: 'no_pass', pass_valid_until: null, open_request: null,
        }] } }),
      });
      // The Enforcement tab's sender last had another property picked.
      await page.addInitScript(() => { localStorage.setItem('lotlogic_boot_request_property', 'enforcement-pick'); });
      await openAsAdmin(page, MAYFIELD, '', world);
      await openPlace(page, 'Send a boot request', 'boots');
      const place = page.getByTestId('pp-panel-boots');
      const car = place.getByTestId('br-candidate');
      await expect(car).toHaveCount(1, { timeout: 30_000 });
      await expect(car.getByRole('button', { name: 'Open the photo of PNX4821 full screen' })).toBeVisible();
      const names = async () => page.evaluate(() => [...document.querySelectorAll('#main-content [aria-label], #main-content [title], #main-content [alt], body > [role="dialog"] [aria-label]')]
        .flatMap((el) => ['aria-label', 'title', 'alt'].map((a) => el.getAttribute(a) ?? '')).filter(Boolean));
      expect((await names()).filter((n) => /camera/i.test(n))).toEqual([]);
      await expectWords(page, world, 'More › Send a boot request, with a car');
      // The car's sheet says the same.
      await car.locator('.oc-body--btn').click();
      const sheet = page.getByTestId('br-sheet');
      await expect(sheet).toBeVisible();
      expect(await sheet.innerText()).not.toMatch(/\bcameras?\b/i);
      expect((await names()).filter((n) => /camera/i.test(n))).toEqual([]);
      await page.keyboard.press('Escape');
      expect(await page.evaluate(() => localStorage.getItem('lotlogic_boot_request_property'))).toBe('enforcement-pick');
      await settle(page, world);
      expectClean(world);
    });

    test('the actions: Pause enforcement, the search at the top; no Hold a car or Request a tow (their composer is the office\'s)', async ({ page }) => {
      const world = await openAsAdmin(page, VOLAIRE);
      const actions = today(page).getByRole('group', { name: 'Actions' });
      await expect(actions.getByRole('button', { name: 'Check a plate' })).toHaveCount(0);
      await expect(actions.getByRole('button', { name: 'Pause enforcement' })).toBeVisible();
      await expect(actions.getByRole('button', { name: 'Hold a car' })).toHaveCount(0);
      await expect(actions.getByRole('button', { name: 'Request a tow' })).toHaveCount(0);

      // Pause enforcement opens the office's sheet (it posts nothing until Save).
      await actions.getByRole('button', { name: 'Pause enforcement' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // The search at the top: words, and no "Request a tow" beside Not registered.
      await today(page).getByRole('searchbox', { name: 'Find a plate, unit or name' }).fill('ZZZ9999');
      await expect(page.getByTestId('plate-result')).toContainText('Not registered');
      await expect(page.getByTestId('plate-result').getByRole('button', { name: 'Request a tow' })).toHaveCount(0);

      // The open requests line opens Requests, read-only for LotLogic.
      await today(page).locator('.ot-reqline').click();
      await expect(page.getByTestId('pp-panel-requests')).toBeVisible();
      await expect(page.getByTestId('pp-panel-requests')).toContainText(OPEN_REQUESTS.tow.ref, { timeout: 30_000 });
      // Read-only, except that a hold can become a parking pass (owner, 2026-12-08): the hold's card
      // has Make it a parking pass and no Extend or Remove; the tow request has none.
      const requests = page.getByTestId('pp-panel-requests');
      await expect(requests.getByRole('button', { name: 'Make it a parking pass' })).toHaveCount(1);
      await expect(requests.getByRole('button', { name: 'Extend' })).toHaveCount(0);
      await expect(requests.getByRole('button', { name: 'Remove' })).toHaveCount(0);
      await settle(page, world);
      expect(world.calls.filter((c) => c.method === 'POST' && c.path.includes('/pauses'))).toEqual([]);
      expectClean(world);
    });

    test('Approve on a registration posts to the queue\'s route, as for the office', async ({ page }) => {
      const world = await openAsAdmin(page, VOLAIRE);
      const regs = page.getByTestId('today-registrations');
      await expect(regs.locator('.ot-reg')).toHaveCount(PENDING.length, { timeout: 30_000 });
      const approve = page.waitForRequest((r) => r.method() === 'POST' && r.url() === `${API_ORIGIN}/apartment/passes/resident/${PENDING[0].id}/approve`);
      await regs.locator('.ot-reg', { hasText: 'Jane Smith' }).getByRole('button', { name: `Approve ${PENDING[0].plate}` }).click();
      await approve;
      await expect(regs.locator('.ot-reg')).toHaveCount(PENDING.length - 1);
      await expect(needs(page).getByTestId('needs-count')).toHaveText(String(PENDING.length - 1));
      await settle(page, world);
      expectClean(world);
    });

    test('plate reads and tow notices are counted per plate, the same in More and in the list', async ({ page }) => {
      const world = createWorld('admin');
      const at = (minAgo: number) => new Date(world.now.getTime() - minAgo * 60_000).toISOString();
      const reads = [
        ...Array.from({ length: 12 }, (_, i) => ({ plate: `RVW${1000 + i}`, ago: 5 + i * 7 })),
        { plate: 'RVW1000', ago: 200 }, { plate: 'RVW1000', ago: 300 },
      ].map((r, i) => ({
        id: `00000000-0000-4000-8099-${String(i + 1).padStart(12, '0')}`, property_id: MAYFIELD.id, plate_text: r.plate, normalized_plate: r.plate,
        confidence: 0.41, image_url: null, event_type: 'entry', camera_id: null, created_at: at(r.ago), visitor_pass_id: null, resident_plate_id: null,
        match_status: 'low_confidence', match_reason: null, matched_at: null, session_id: null, plate_sessions: null, alpr_cameras: null,
      }));
      world.tables.plate_events.push(...reads);
      world.tables.alpr_violations = [
        ...Array.from({ length: 27 }, (_, i) => ({ plate: `STK${2000 + i}`, ago: 30 + i * 11 })),
        { plate: 'STK2000', ago: 900 }, { plate: 'STK2001', ago: 950 },
      ].map((v, i) => ({
        id: `00000000-0000-4000-8098-${String(i + 1).padStart(12, '0')}`, property_id: MAYFIELD.id, plate_text: v.plate, status: 'dispatch_failed',
        created_at: at(v.ago), dispatch_attempts: 3, last_dispatch_error: 'timeout', plate_events: null,
      }));
      await openAsAdmin(page, MAYFIELD, '', world);
      await settle(page, world);
      await more(page).click();
      await expect(menu(page).getByRole('button', { name: /^Plate reads to check/ })).toHaveText('Plate reads to check · 12');
      await expect(menu(page).getByRole('button', { name: /^Tow notices not sent/ })).toHaveText('Tow notices not sent · 27');
      await menu(page).getByRole('button', { name: /^Plate reads to check/ }).click();
      const listed = async (id: string) => page.getByTestId(id).locator('[data-plate]').count();
      expect(await listed('pp-panel-review')).toBe(12);
      await openPlace(page, 'Tow notices not sent', 'stuck');
      expect(await listed('pp-panel-stuck')).toBe(27);
      await expectWords(page, world, 'More › Tow notices not sent');
      expectClean(world);
    });

    test('the keyboard: More is a disclosure, a place takes the focus, Back returns it to the switch', async ({ page }) => {
      const world = await openAsAdmin(page);
      await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
      await more(page).click();
      await expect(more(page)).toHaveAttribute('aria-expanded', 'true');
      await expect(menu(page)).toHaveAttribute('id', (await more(page).getAttribute('aria-controls'))!);
      await menu(page).getByRole('button').first().focus();
      await page.keyboard.press('Escape');
      await expect(menu(page)).toHaveCount(0);
      await expect(more(page)).toBeFocused();

      await more(page).click();
      await menu(page).getByRole('button', { name: /^Requests/ }).click();
      await expect(page.locator('#pp-place-title')).toBeFocused();
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(switchTo(page, 'today')).toBeFocused();
      await expect(today(page)).toBeVisible();
      await settle(page, world);
      expectClean(world);
    });

    test('On Property: Open in Registrations opens the Parking passes place and moves the focus to its title', async ({ page }) => {
      const world = await openAsAdmin(page, MAYFIELD);
      await switchTo(page, 'vehicles').click();
      await vehicles(page).getByRole('searchbox', { name: 'Find a plate or unit' }).fill('BVE2268');
      const car = vehicles(page).getByTestId('stay-row').filter({ hasText: 'BVE2268' });
      await expect(car).toHaveCount(1, { timeout: 30_000 });
      await car.click();
      const panel = page.getByTestId('car-panel');
      await panel.getByRole('button', { name: /^See registration/ }).click();
      await panel.getByRole('button', { name: 'Open in Registrations' }).click();
      await expect(page.getByTestId('pp-panel-passes')).toBeVisible();
      await expect(page.locator('#pp-place-title')).toBeFocused();
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(vehicles(page)).toBeVisible();
      await settle(page, world);
      expectClean(world);
    });

    test('a property without parking passes: More › Parking passes says "Parking passes", never Visitor', async ({ page }) => {
      const world = createWorld('admin');
      const me = (world.authMe.properties as Array<Record<string, any>>).find((x) => x.id === VOLAIRE.id)!;
      me.features = { ...me.features, passes: false };
      await openAsAdmin(page, VOLAIRE, '', world);
      await openPlace(page, 'Parking passes', 'passes');
      const place = page.getByTestId('pp-panel-passes');
      await expect(place.getByTestId('upsell-panel')).toContainText('Parking passes');
      await expectWords(page, world, 'More › Parking passes, no parking-pass flow');
      expectClean(world);
    });

    test('deep links: an old section lands in its place; the old Cameras chip opens Settings, which has no camera setup', async ({ page }) => {
      let world = await openAsAdmin(page, VOLAIRE, '&section=requests');
      await expect(page.getByTestId('pp-panel-requests')).toBeVisible();
      await expect(page.getByText(OPEN_REQUESTS.hold.ref).first()).toBeVisible({ timeout: 30_000 });
      await settle(page, world);
      expectClean(world);

      world = await openAsAdmin(page, MAYFIELD, '&section=cameras');
      const settings = page.getByTestId('pp-panel-settings');
      await expect(settings).toBeVisible();
      await expect(settings.getByText('Parking rules')).toBeVisible();
      await expectWords(page, world, 'Settings from ?section=cameras');
      await expect(settings).not.toContainText(/ALPR|Register/);

      world = await openAsAdmin(page, MAYFIELD, '&section=passes');
      await expect(vehicles(page)).toBeVisible();
      await settle(page, world);
      expectClean(world);
    });

    test('Today reads the cars every 30 s, the pauses and the boot requests once a minute, never twice', async ({ page }) => {
      const world = createWorld('admin');
      await page.clock.install({ time: world.now });
      await enter(page, server.origin, world, { clock: false, path: `/app?property=${MAYFIELD.id}` });
      await expect(dayCards(page).first()).toBeVisible({ timeout: 30_000 });
      await settle(page, world);
      const reads = (path: string) => world.calls.filter((c) => c.method === 'GET' && c.path === path).length;
      const before = {
        presence: reads('/apartment/passes/presence'),
        pauses: reads(`/apartment/properties/${MAYFIELD.id}/pauses`),
        boots: reads('/boot-approvals'),
      };
      await page.clock.runFor(61_000);
      await settle(page, world);
      // One loader for Today and On Property (spec 2026-12-02 §5.3): who is here every 30 s.
      expect(reads('/apartment/passes/presence')).toBe(before.presence + 2);
      expect(reads(`/apartment/properties/${MAYFIELD.id}/pauses`)).toBe(before.pauses + 1);
      expect(reads('/boot-approvals')).toBe(before.boots + 1);
      expectClean(world);
    });

    test('accessibility: no serious problems on Today and on More, both themes', async ({ page }) => {
      const world = await openAsAdmin(page);
      await expect(dayCards(page).first()).toBeVisible({ timeout: 30_000 });
      // The theme switch is a click outside More, which closes it: open it again after each switch.
      const openMore = async () => {
        if ((await more(page).getAttribute('aria-expanded')) !== 'true') await more(page).click();
        await expect(menu(page)).toBeVisible();
      };
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await settle(page, world);
        await openMore();
        const { violations } = await new AxeBuilder({ page }).include('#main-content')
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }));
        expect(blocking, theme).toEqual([]);
      }
      await setTheme(page, 'light');
      await settle(page, world);
      await openMore();
      fs.mkdirSync(SHOTS_DIR, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS_DIR, `admin-office-more-${DESKTOP.width}-light.png`), animations: 'disabled' });
      expectClean(world);
    });

    test('View as Partner still gets the tow company\'s simplified page', async ({ page }) => {
      const world = await enter(page, server.origin, 'admin');
      await page.getByRole('button', { name: /View as Partner/ }).click();
      await page.getByRole('menuitem', { name: /N Style/ }).click();
      const card = page.locator('button', { hasText: 'View property' }).first();
      await expect(card).toBeVisible({ timeout: 30_000 });
      await card.click();
      await expect(page.getByTestId('property-simple')).toBeVisible({ timeout: 30_000 });
      await expect(screen(page)).toHaveCount(0);
      await settle(page, world);
    });

    test('Stevenson\'s keeps the classic page for the admin, and the tow company keeps the simplified page', async ({ page, browser }) => {
      const world = await enter(page, server.origin, 'admin', { path: `/app?property=${PROPERTIES.stevensons.id}` });
      await expect(page.getByTestId('pd-section-chips')).toBeVisible({ timeout: 30_000 });
      await expect(screen(page)).toHaveCount(0);
      await settle(page, world);
      expectClean(world);

      const towPage = await browser.newPage({ viewport: DESKTOP, ...WORLD_USE });
      const towWorld = await enter(towPage, server.origin, 'partner', { path: `/app?property=${MAYFIELD.id}` });
      await expect(towPage.getByTestId('property-simple')).toBeVisible({ timeout: 30_000 });
      await expect(screen(towPage)).toHaveCount(0);
      await settle(towPage, towWorld);
      await towPage.close();
    });
  });

  test.describe('390 px', () => {
    test.use({ viewport: PHONE });

    test('the phone: Today, More from the header, a place and Back, the app\'s own bar, no side scroll', async ({ page }) => {
      const world = await openAsAdmin(page);
      await expect(dayCards(page).first()).toBeVisible({ timeout: 30_000 });
      await expectNoSideScroll(page);
      await shoot(page, 'admin-office-today', { world, themes: ['light'] });
      await more(page).click();
      const box = await menu(page).boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(PHONE.width);
      await expectNoSideScroll(page);
      await page.screenshot({ path: path.join(SHOTS_DIR, `admin-office-more-${PHONE.width}-light.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      expectClean(world);
    });
  });
});

// Runs on the iPhone project too (WebKit, the engine of the app's WebView).
test.describe('LotLogic\'s screen on an iPhone', () => {
  test('390 px: Today renders, More opens a place, Back returns, the app\'s bar shows, no side scroll', async ({ page }) => {
    await page.setViewportSize(PHONE);
    const world = await openAsAdmin(page);
    await expect(today(page)).toBeVisible();
    await expect(page.locator('.bottom-nav')).toBeVisible();
    await expect(page.getByTestId('pp-bottom-nav')).toHaveCount(0);
    await expectNoSideScroll(page);
    await more(page).click();
    const box = await menu(page).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(PHONE.width);
    await menu(page).getByRole('button', { name: /^Parking passes/ }).click();
    await expect(page.getByTestId('pp-panel-passes')).toBeVisible();
    await expectNoSideScroll(page);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(today(page)).toBeVisible();
    await expectNoSideScroll(page);
    await settle(page, world);
    expectClean(world);
  });
});

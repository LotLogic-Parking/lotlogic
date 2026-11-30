/**
 * The property page, simplified (mockup approved 2026-11-30: Property.dc.html, PropertyPhone.dc.html),
 * as a platform admin sees it: the header with the plate check, ONE "Needs attention" list, the three
 * tabs (On the property now · Parking passes · History), "More" and Settings, and on a phone the
 * segmented Now / Passes / History row, the cards two across and its own bottom bar.
 * docs/property-page.md says who gets this page and where every old section went.
 *
 * Self-contained like office-today.spec.ts: builds and serves THIS branch's frontend, starts signed in
 * from a stored session (tests/fixtures/dashboardWorld.ts) and answers every call from the mock world.
 * No backend, no logins, no production data. Screenshots land in tests/test-results/dash-screens/.
 */
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';
import {
  DESKTOP, OPEN_REQUESTS, PENDING, PHONE, PROPERTIES, WORLD_USE,
  createWorld, enter, problems, setTheme, settle, shoot, type World,
} from '../fixtures/dashboardWorld';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); });
test.afterAll(async () => { await server.close(); });
test.use(WORLD_USE);

const MAYFIELD = PROPERTIES.mayfield;   // cameras, N Style Towing, cars on the property
const VOLAIRE = PROPERTIES.volaire;     // no camera, three registrations waiting, an open hold and tow

const simple = (page: Page) => page.getByTestId('property-simple');
const attention = (page: Page) => page.getByTestId('needs-attention');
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

/** Never a camera's name, status or count on the page (decision 2026-11-30); the words "camera(s)" only inside Settings. */
async function expectNoCameras(page: Page, world: World) {
  const text = await page.locator('#main-content').innerText();
  expect(text).not.toMatch(/\bcameras?\b/i);
  for (const name of cameraNames(world)) expect(text).not.toContain(name);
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

/** Opens one property the way a platform admin does from a link (Admin › Today "Open property", an email). */
async function openAsAdmin(page: Page, p = MAYFIELD, query = '') {
  const world = await enter(page, server.origin, 'admin', { path: `/app?property=${p.id}${query}` });
  await expect(simple(page)).toBeVisible({ timeout: 30_000 });
  return world;
}

test.describe('Property page, simplified @desktop-only', () => {
  test.describe('1280 px', () => {
    test.use({ viewport: DESKTOP });

    test('an admin opens a property: header, Needs attention, the three tabs, no cameras', async ({ page }) => {
      const world = await openAsAdmin(page);
      await expect(page.getByRole('heading', { level: 1, name: MAYFIELD.name })).toBeVisible();
      await expect(page.getByTestId('pp-head')).toContainText(`${MAYFIELD.address} · N Style Towing · ${MAYFIELD.units} units`);
      await expect(page.getByTestId('enforcement-status')).toHaveText('Enforcement on');
      await expect(page.getByTestId('pp-head').getByRole('button', { name: /Parking pass/ })).toBeVisible();
      await expect(page.getByRole('search', { name: 'Check a plate' })).toBeVisible();

      // One list of what needs a person, each row a dot, the plate, one phrase and the way to it.
      await expect(attention(page).getByRole('heading', { name: /^Needs attention/ })).toBeVisible();
      const rows = attention(page).getByTestId('attention-row');
      await expect(rows.first()).toBeVisible();
      expect(await rows.count()).toBeLessThanOrEqual(4);
      await expect(attention(page).getByRole('button', { name: /^See all \d+$/ })).toBeVisible();
      await attention(page).getByRole('button', { name: /^See all \d+$/ }).click();
      expect(await rows.count()).toBeGreaterThan(4);
      await expect(attention(page).locator('[data-kind="nopass"]').first()).toBeVisible();

      // The three tabs; Now opens on the cars as photo cards with their filters.
      await expectTabs(page, ['On the property now', 'Parking passes', 'History']);
      await expect(tab(page, 'On the property now')).toHaveAttribute('aria-selected', 'true');
      await expect(panel(page).getByTestId('car-card').first()).toBeVisible();
      await expect(panel(page).getByRole('group', { name: 'Filter' }).getByRole('button')).toHaveText([/^All \d+/, /^No pass \d+/, /^Ends soon \d+/, /^Parking pass \d+/]);
      await expectNoCameras(page, world);
      await expect(page.locator('#main-content')).not.toContainText(/\b(residents?|visitors?|guests?|drivers?)\b/i);
      await shoot(page, 'property-simple-admin', { world });
      expectClean(world);
    });

    test('every old section is reachable: Passes list, Traffic, Requests, the queue, the plate list, reads, stuck tows, Settings', async ({ page }) => {
      const world = await openAsAdmin(page);
      // Now › List is the old Passes screen (rows, details, actions).
      await panel(page).getByRole('group', { name: 'Show the cars as' }).getByRole('button', { name: 'List' }).click();
      await expect(page.getByTestId('passes-tab')).toBeVisible({ timeout: 30_000 });

      // Parking passes: the approval queue, and the plate list with + Add, Approve, Remove.
      await tab(page, 'Parking passes').click();
      await expect(panel(page).getByRole('button', { name: /^Needs review/ })).toBeVisible({ timeout: 30_000 });
      await panel(page).getByTestId('pp-plates').locator('summary').click();
      await expect(panel(page).getByRole('button', { name: '+ Add' })).toBeVisible();

      // History: what happened, then the visits and busy hours (the old Traffic).
      await tab(page, 'History').click();
      await expect(page.getByTestId('pp-history')).toBeVisible();
      await panel(page).getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Visits and busy hours' }).click();
      await expect(panel(page).getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Visits and busy hours' })).toHaveAttribute('aria-pressed', 'true');

      // More: Requests, the plate reads to check, the tow notices not sent.
      const more = page.getByRole('button', { name: 'More', exact: true });
      await more.click();
      await expect(page.getByTestId('pp-more-menu').getByRole('button')).toHaveText([/^Requests/, /^Plate reads to check/, /^Tow notices not sent/]);
      await page.getByTestId('pp-more-menu').getByRole('button', { name: /^Requests/ }).click();
      await expect(page.getByTestId('pp-panel-requests')).toBeVisible();
      await expect(page.getByTestId('needs-attention')).toHaveCount(0);           // a place opens at the top
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(tab(page, 'History')).toHaveAttribute('aria-selected', 'true');
      await more.click();
      await page.getByTestId('pp-more-menu').getByRole('button', { name: /^Plate reads to check/ }).click();
      await expect(page.getByTestId('pp-panel-review')).toBeVisible();
      await more.click();
      await page.getByTestId('pp-more-menu').getByRole('button', { name: /^Tow notices not sent/ }).click();
      await expect(page.getByTestId('pp-panel-stuck')).toBeVisible();

      // Settings: the rules, the two QR codes, and (platform admins only) camera setup.
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await expect(page.getByTestId('pp-panel-settings')).toBeVisible();
      await expect(page.getByTestId('pp-panel-settings').getByText('Parking rules')).toBeVisible();
      await expect(page.getByTestId('pp-panel-settings').locator('.pd-qr-tile')).toHaveCount(2);
      await expect(page.getByTestId('pp-panel-settings').getByText('ALPR Cameras')).toBeVisible();
      await settle(page, world);
      expectClean(world);
    });

    test('a Needs attention row opens its thing: a registration opens the queue on it, a request opens Requests', async ({ page }) => {
      const world = await openAsAdmin(page, VOLAIRE);
      await expect(attention(page).locator('[data-kind="registration"]').first()).toBeVisible({ timeout: 30_000 });
      // No camera at The Volaire: the Now tab says so without the word, and lists no cards.
      await expect(page.getByTestId('pp-now-empty')).toBeVisible();
      await attention(page).getByRole('button', { name: /^See all/ }).click().catch(() => undefined);
      await expect(attention(page).locator('[data-kind="registration"]')).toHaveCount(PENDING.length);
      await expect(attention(page).locator('[data-kind="tow"]')).toContainText(OPEN_REQUESTS.tow.ref);
      await expect(attention(page).locator('[data-kind="hold"]')).toContainText(OPEN_REQUESTS.hold.ref);

      await attention(page).locator('[data-kind="registration"]').first().getByRole('button').click();
      await expect(tab(page, 'Parking passes')).toHaveAttribute('aria-selected', 'true');
      await expect(panel(page).getByRole('button', { name: /^Needs review/ })).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });

      await attention(page).locator('[data-kind="tow"]').getByRole('button').click();
      await expect(page.getByTestId('pp-panel-requests')).toBeVisible();
      await expect(page.getByTestId('pp-panel-requests')).toContainText(OPEN_REQUESTS.tow.ref);
      await expectNoCameras(page, world);
      await settle(page, world);
      expectClean(world);
    });

    test('Check a plate answers in words, and "+ Parking pass" opens the existing pass form', async ({ page }) => {
      const world = await openAsAdmin(page, VOLAIRE);
      const search = page.getByRole('search', { name: 'Check a plate' });
      await search.getByRole('textbox').fill(PENDING[0].plate);
      await search.getByRole('button', { name: 'Check' }).click();
      await expect(page.getByTestId('plate-result')).toContainText('Waiting for approval');
      await expect(page.getByTestId('plate-result')).not.toContainText('above');
      await search.getByRole('textbox').fill('ZZZ9999');
      await search.getByRole('button', { name: 'Check' }).click();
      await expect(page.getByTestId('plate-result')).toContainText('Not registered');

      await page.getByTestId('pp-head').getByRole('button', { name: /Parking pass/ }).click();
      await expect(tab(page, 'Parking passes')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#pp-add-plate').getByPlaceholder('Plate (e.g. ABC1234)')).toBeFocused();
      await settle(page, world);
      expectClean(world);
    });

    test('a card photo opens the full-screen viewer, which says when the car was seen; no serious accessibility problems, both themes', async ({ page }) => {
      const world = await openAsAdmin(page);
      await panel(page).getByTestId('car-card').first().getByRole('button', { name: /full screen/ }).click();
      const viewer = page.getByTestId('photo-viewer');
      await expect(viewer).toBeVisible();
      await expect(viewer).toContainText(/Seen /);
      await expect(viewer).not.toContainText(/camera|Entrance/i);
      await page.keyboard.press('Escape');
      await expect(viewer).toHaveCount(0);

      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await settle(page, world);
        const { violations } = await new AxeBuilder({ page }).include('#main-content')
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }));
        expect(blocking, theme).toEqual([]);
      }
      expectClean(world);
    });

    // Every place one tap from the tabs, not only the default view: the list, the visits, each More place.
    // "parking pass" only (CLAUDE.md), and no camera (decision 2026-11-30). Settings is left out: camera
    // setup lives there for platform admins on purpose.
    for (const p of [MAYFIELD, VOLAIRE]) {
      test(`${p.name}: Now › List, History › Visits and every More place say "parking pass" and never camera`, async ({ page }) => {
        const world = await openAsAdmin(page, p);
        const words = async (where: string) => {
          await settle(page, world);
          const text = await page.locator('#main-content').innerText();
          expect(text, where).not.toMatch(/\b(residents?|visitors?|guests?|permanent|temporary|drivers?)\b/i);
          expect(text, where).not.toMatch(/\bcameras?\b/i);
          for (const name of cameraNames(world)) expect(text, where).not.toContain(name);
        };
        await words('Now › Cards');

        await panel(page).getByRole('group', { name: 'Show the cars as' }).getByRole('button', { name: 'List' }).click();
        await expect(page.getByTestId('passes-tab')).toBeVisible({ timeout: 30_000 });
        if (p === VOLAIRE) await expect(page.getByTestId('passes-tab')).toContainText('Cars on the property show here once LotLogic finishes setup.');
        else await expect(page.getByTestId('passes-tab')).toContainText('Long-term parking passes here');
        await words('Now › List');

        await tab(page, 'Parking passes').click();
        await expect(panel(page).getByRole('button', { name: /^Needs review/ })).toBeVisible({ timeout: 30_000 });
        await words('Parking passes');

        await tab(page, 'History').click();
        await expect(page.getByTestId('pp-history')).toBeVisible();
        await words('History › Activity');
        await panel(page).getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Visits and busy hours' }).click();
        await expect(page.getByTestId('traffic-source')).toBeVisible({ timeout: 30_000 });
        await words('History › Visits');

        const more = page.getByRole('button', { name: 'More', exact: true });
        for (const [name, id] of [['Requests', 'requests'], ['Plate reads to check', 'review'], ['Tow notices not sent', 'stuck']] as const) {
          await more.click();
          await page.getByTestId('pp-more-menu').getByRole('button', { name: new RegExp(`^${name}`) }).click();
          await expect(page.getByTestId(`pp-panel-${id}`)).toBeVisible();
          await words(`More › ${name}`);
        }
        expectClean(world);
      });
    }

    // One read per thing: the page already holds the passes and the cars, and a view that polls the same
    // route itself takes over the page's poll for as long as it is open (lib/propertyPage.js pagePolls).
    test('Check a plate answers from the passes the page already has: no second read', async ({ page }) => {
      const world = await openAsAdmin(page, VOLAIRE);
      await expect(attention(page).locator('[data-kind="registration"]').first()).toBeVisible({ timeout: 30_000 });
      await settle(page, world);
      const permitReads = () => world.calls.filter((c) => c.method === 'GET' && c.path === '/apartment/passes/permits').length;
      const before = permitReads();
      const search = page.getByRole('search', { name: 'Check a plate' });
      for (const plate of [PENDING[0].plate, 'ZZZ9999']) {
        await search.getByRole('textbox').fill(plate);
        await search.getByRole('button', { name: 'Check' }).click();
        await expect(page.getByTestId('plate-result')).toContainText(plate === 'ZZZ9999' ? 'Not registered' : 'Waiting for approval');
      }
      await settle(page, world);
      expect(permitReads()).toBe(before);
      expectClean(world);
    });

    test('Check a plate answers from the passes as this page leaves them: a pass removed here is gone at once', async ({ page }) => {
      const world = await openAsAdmin(page, VOLAIRE);
      const held = new Set(world.requests.map((r) => r.plate));
      const pass = world.residents.find((r) => r.property_id === VOLAIRE.id && r.status === 'approved' && !held.has(r.plate_text))!;
      // The plate list's Remove (db.removeResidentPlate: PATCH resident_plates active=false); the passes route then leaves it out.
      world.overrides.push({
        method: 'PATCH', url: /\/rest\/v1\/resident_plates\?/, respond: ({ url }) => {
          const id = (url.searchParams.get('id') ?? '').replace(/^eq\./, '');
          const row = world.residents.find((r) => r.id === id); if (row) row.status = 'void';
          const plateRow = (world.tables.resident_plates ?? []).find((r) => r.id === id); if (plateRow) plateRow.active = false;
          return { status: 204, body: '' };
        },
      });
      const search = page.getByRole('search', { name: 'Check a plate' });
      const check = async (plate: string) => {
        await search.getByRole('textbox').fill(plate);
        await search.getByRole('button', { name: 'Check' }).click();
      };
      await expect(attention(page).locator('[data-kind="registration"]').first()).toBeVisible({ timeout: 30_000 });
      await check(pass.plate_text);
      await expect(page.getByTestId('plate-result')).toContainText('Registered');

      await tab(page, 'Parking passes').click();
      await panel(page).getByTestId('pp-plates').locator('summary').click();
      await panel(page).getByRole('button', { name: `Remove ${pass.plate_text}` }).click();
      await page.getByRole('button', { name: 'Remove pass' }).click();
      await expect(panel(page).getByRole('button', { name: `Remove ${pass.plate_text}` })).toHaveCount(0);
      await check(pass.plate_text);
      await expect(page.getByTestId('plate-result')).toContainText('Not registered');   // not a minute later: now
      await settle(page, world);
      expectClean(world);
    });

    test('Now › List, Parking passes and Requests read their own lists; the page does not read them a second time', async ({ page }) => {
      const world = createWorld('admin');
      await page.clock.install({ time: world.now });
      await enter(page, server.origin, world, { clock: false, path: `/app?property=${MAYFIELD.id}` });
      await expect(simple(page)).toBeVisible({ timeout: 30_000 });
      await expect(panel(page).getByTestId('car-card').first()).toBeVisible({ timeout: 30_000 });
      await settle(page, world);
      const reads = (path: string) => world.calls.filter((c) => c.method === 'GET' && c.path === path).length;

      // Now › List: the list reads the cars (and every 30 s after); the passes come from the page.
      let presence = reads('/apartment/passes/presence');
      const permits = reads('/apartment/passes/permits');
      await panel(page).getByRole('group', { name: 'Show the cars as' }).getByRole('button', { name: 'List' }).click();
      await expect(page.getByTestId('passes-tab')).toBeVisible({ timeout: 30_000 });
      await settle(page, world);
      expect(reads('/apartment/passes/presence')).toBe(presence + 1);
      expect(reads('/apartment/passes/permits')).toBe(permits);
      presence = reads('/apartment/passes/presence');
      await page.clock.runFor(61_000);
      await settle(page, world);
      expect(reads('/apartment/passes/presence')).toBe(presence + 2);              // the list's two, none of the page's
      await expect(attention(page).locator('[data-kind="nopass"]').first()).toBeVisible();   // still fed, by the list

      // Parking passes: the queue re-reads the passes each minute in place of the page (once, not twice).
      await tab(page, 'Parking passes').click();
      await expect(panel(page).getByRole('button', { name: /^Needs review/ })).toBeVisible({ timeout: 30_000 });
      await settle(page, world);
      const passes = reads('/apartment/passes/permits');
      await page.clock.runFor(61_000);
      await settle(page, world);
      expect(reads('/apartment/passes/permits')).toBe(passes + 1);

      // Requests: its own 30 s poll; the page's stops while it is open.
      const active = () => world.calls.filter((c) => c.method === 'GET' && c.path === '/apartment/requests' && c.url.includes('view=active')).length;
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByTestId('pp-more-menu').getByRole('button', { name: /^Requests/ }).click();
      await expect(page.getByTestId('pp-panel-requests')).toBeVisible();
      await settle(page, world);
      const before = active();
      await page.clock.runFor(61_000);
      await settle(page, world);
      expect(active()).toBe(before + 2);
      expectClean(world);
    });

    test('plate reads and tow notices count plates, the same in Needs attention, More and the list each row opens', async ({ page }) => {
      const world = createWorld('admin');
      const at = (minAgo: number) => new Date(world.now.getTime() - minAgo * 60_000).toISOString();
      // 12 plates to check (the old list stopped at 10), one read three times; 30 notices for 27 plates (it stopped at 25).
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
        { plate: 'STK2000', ago: 900 }, { plate: 'STK2001', ago: 950 }, { plate: 'STK2001', ago: 990 },
      ].map((v, i) => ({
        id: `00000000-0000-4000-8098-${String(i + 1).padStart(12, '0')}`, property_id: MAYFIELD.id, plate_text: v.plate, status: 'dispatch_failed',
        created_at: at(v.ago), dispatch_attempts: 3, last_dispatch_error: 'timeout', plate_events: null,
      }));
      await enter(page, server.origin, world, { path: `/app?property=${MAYFIELD.id}` });
      await expect(simple(page)).toBeVisible({ timeout: 30_000 });
      await expect(attention(page).getByRole('button', { name: /^See all/ })).toBeVisible({ timeout: 30_000 });
      await settle(page, world);
      await attention(page).getByRole('button', { name: /^See all/ }).click();
      await expect(attention(page).locator('[data-kind="review"]').first()).toBeVisible();
      const plates = async (kind: string) => (await attention(page).locator(`[data-kind="${kind}"] .pp-att-plate`).allInnerTexts()).map((t) => t.trim()).sort();
      const reviewPlates = await plates('review');
      const stuckPlates = await plates('stuck');
      expect(reviewPlates).toHaveLength(12);
      expect(stuckPlates).toHaveLength(27);

      const more = page.getByRole('button', { name: 'More', exact: true });
      await more.click();
      await expect(page.getByTestId('pp-more-menu').getByRole('button', { name: /^Plate reads to check/ })).toHaveText('Plate reads to check · 12');
      await expect(page.getByTestId('pp-more-menu').getByRole('button', { name: /^Tow notices not sent/ })).toHaveText('Tow notices not sent · 27');
      await page.getByTestId('pp-more-menu').getByRole('button', { name: /^Plate reads to check/ }).click();
      const listed = async (id: string) => (await page.getByTestId(id).locator('[data-plate]').evaluateAll((els) => els.map((e) => e.getAttribute('data-plate')))).sort();
      expect(await listed('pp-panel-review')).toEqual(reviewPlates);

      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await attention(page).getByRole('button', { name: /^See all/ }).click();
      await attention(page).locator('[data-kind="stuck"]').last().getByRole('button').click();
      await expect(page.getByTestId('pp-panel-stuck')).toBeVisible();
      expect(await listed('pp-panel-stuck')).toEqual(stuckPlates);
      await settle(page, world);
      expectClean(world);
    });

    test('the keyboard: More is a disclosure, a place takes the focus, Back returns it to the tab, Home and End', async ({ page }) => {
      const world = await openAsAdmin(page);
      const more = page.getByRole('button', { name: 'More', exact: true });
      const list = page.getByTestId('pp-more-menu');
      await expect(more).not.toHaveAttribute('aria-haspopup', /.*/);
      await expect(more).toHaveAttribute('aria-expanded', 'false');

      // Escape closes it and gives the focus back to More; a click elsewhere closes it.
      await more.click();
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      await expect(list).toHaveAttribute('id', (await more.getAttribute('aria-controls'))!);
      await list.getByRole('button').first().focus();
      await page.keyboard.press('Escape');
      await expect(list).toHaveCount(0);
      await expect(more).toBeFocused();
      await more.click();
      await page.getByRole('heading', { level: 1, name: MAYFIELD.name }).click();
      await expect(list).toHaveCount(0);

      // A place from More: its title takes the focus. Back: the tab it came from does.
      await tab(page, 'History').click();
      await more.click();
      await list.getByRole('button', { name: /^Requests/ }).click();
      await expect(page.getByTestId('pp-panel-requests').locator('.pp-place-head h2')).toBeFocused();
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(page.locator('#pp-tab-history')).toBeFocused();
      await expect(tab(page, 'History')).toHaveAttribute('aria-selected', 'true');
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await expect(page.getByTestId('pp-panel-settings').locator('.pp-place-head h2')).toBeFocused();
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(page.locator('#pp-tab-history')).toBeFocused();

      // The tablist: arrows, then Home and End.
      await page.keyboard.press('Home');
      await expect(page.locator('#pp-tab-now')).toBeFocused();
      await expect(tab(page, 'On the property now')).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('End');
      await expect(page.locator('#pp-tab-history')).toBeFocused();
      await expect(tab(page, 'History')).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('ArrowLeft');
      await expect(page.locator('#pp-tab-passes')).toBeFocused();
      await settle(page, world);
      expectClean(world);
    });

    test('a deep link to an old section lands in its new place', async ({ page }) => {
      const world = await openAsAdmin(page, VOLAIRE, '&section=requests');
      await expect(page.getByTestId('pp-panel-requests')).toBeVisible();
      await expect(page.getByText(OPEN_REQUESTS.hold.ref).first()).toBeVisible({ timeout: 30_000 });
      await settle(page, world);
      expectClean(world);
    });
  });

  test.describe('390 px', () => {
    test.use({ viewport: PHONE });

    test('the phone: compact header, Now / Passes / History, cards two across, its own bottom bar, no side scroll', async ({ page }) => {
      const world = await openAsAdmin(page);
      await expectTabs(page, ['Now', 'Passes', 'History']);
      await expect(attention(page).getByTestId('attention-row')).toHaveCount(2);
      await expect(attention(page).getByRole('button', { name: /^See all \d+$/ })).toBeVisible();

      const cards = panel(page).getByTestId('car-card');
      await expect(cards.nth(1)).toBeVisible();
      const [a, b] = await Promise.all([cards.nth(0).boundingBox(), cards.nth(1).boundingBox()]);
      expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);                  // side by side
      expect(a!.width).toBeLessThan(200);

      // The property's bar replaces the app's: Properties · Requests · Boots · Account (this login has Enforcement).
      const bar = page.getByTestId('pp-bottom-nav');
      await expect(bar).toBeVisible();
      await expect(bar.getByRole('button')).toHaveText(['Properties', 'Requests', 'Boots', 'Account']);
      await expect(bar.getByRole('button', { name: 'Properties' })).toHaveAttribute('aria-current', 'page');
      await expect(page.locator('.bottom-nav')).toBeHidden();
      const barBox = await bar.boundingBox();
      expect(Math.round(barBox!.y + barBox!.height)).toBe(PHONE.height);
      await expectNoSideScroll(page);
      await expectNoCameras(page, world);
      await shoot(page, 'property-simple-admin', { world });

      await tab(page, 'Passes').click();
      await expectNoSideScroll(page);
      await tab(page, 'History').click();
      await expectNoSideScroll(page);

      await bar.getByRole('button', { name: 'Requests' }).click();
      await expect(page.getByTestId('pp-panel-requests')).toBeVisible();
      await expect(bar.getByRole('button', { name: 'Requests' })).toHaveAttribute('aria-current', 'page');
      await expectNoSideScroll(page);
      await bar.getByRole('button', { name: 'Boots' }).click();
      await expect(page.getByTestId('enforcement-page')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('.bottom-nav')).toBeVisible();          // back on the app's own bar
      await settle(page, world);
      // The Enforcement tab's own boot-request calls are not part of the mock world (the same gap
      // dashboard-world.spec.ts's agent test meets); everything the property page asked for was answered.
      expect(world.unhandled.filter((u) => !u.includes('/boot-approvals'))).toEqual([]);
      expect(problems(world, [/boot-approvals/]).consoleErrors).toEqual([]);
    });
  });
});

// Runs on the iPhone project too (WebKit, the engine of the app's WebView): the bar sits on the home indicator's inset.
test.describe('Property page on an iPhone', () => {
  test('390 px: the bottom bar, the segmented tabs, no side scroll', async ({ page }) => {
    await page.setViewportSize(PHONE);
    const world = await openAsAdmin(page);
    await expectTabs(page, ['Now', 'Passes', 'History']);
    await expect(page.getByTestId('pp-bottom-nav').getByRole('button')).toHaveText(['Properties', 'Requests', 'Boots', 'Account']);
    const pad = await page.getByTestId('pp-bottom-nav').evaluate((el) => getComputedStyle(el).paddingBottom);
    expect(pad).toMatch(/px$/);
    await expectNoSideScroll(page);
    await settle(page, world);
    expectClean(world);
  });
});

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
      // LotLogic does see it there: the world draws the upsell the tow company must not get.
      const adminPage = await browser.newPage({ viewport: DESKTOP, ...WORLD_USE });
      const adminWorld = await enter(adminPage, server.origin, noQr(createWorld('admin')), { path: `/app?property=${FORT_MILL.id}` });
      await expect(simple(adminPage)).toBeVisible({ timeout: 30_000 });
      await adminPage.getByRole('button', { name: 'Settings', exact: true }).click();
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

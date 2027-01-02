/**
 * Live cameras (frontend/src/pages/LiveCameras.jsx): live view and pan/tilt of a property's PTZ cameras.
 *
 * Owner, 2026-12-15: "instead of a separate tab they should be accessed via the properties tab, when I open
 * its assigned property", LotLogic's agents keep access, and "the only types of lots that will get live
 * view are strip malls" (properties.is_strip_mall, set on the admin Properties panel; it changes nothing
 * else about the property). So, at a strip mall: a LotLogic camera admin opens the property
 * (LotLogic's screen) → More → Live cameras; an agent opens them from their properties in the Enforcement
 * tab. Either way the page gets a pass from boot-portal (GET camera-pass), then talks to the camera runner:
 * GET /cameras (each with its property_id), an MJPEG <img> at /cam/<id>/stream?t=, POST moves.
 *
 * Built on the mock world (tests/fixtures/dashboardWorld.ts) with `boots.cameraRunner` set, plus a fake
 * runner here. No backend, no logins, no production data.
 */
import path from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';
import { PROPERTIES, WORLD_USE, createWorld, mockBackend, signIn, type Who, type World } from '../fixtures/dashboardWorld';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const RUNNER = 'https://runner.test';
const MAYFIELD = PROPERTIES.mayfield;
const VOLAIRE = PROPERTIES.volaire;
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><rect width="16" height="9" fill="#345"/></svg>';
// Two cameras at Mayfield, one at another property, one nowhere yet.
const CAMS = [
  { id: '18ef3c3ef671', site: 'Site A', name: 'Main', property_id: MAYFIELD.id, ptz: true },
  { id: '18ef3c11ce77', site: 'Site A', name: 'Dumpster', property_id: MAYFIELD.id, ptz: true },
  { id: '18ef3cd016f9', site: 'Site B', name: 'Gate', property_id: VOLAIRE.id, ptz: true },
  { id: '18ef3c000000', site: 'Site C', name: 'Spare', property_id: null, ptz: false },
];

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); });
test.afterAll(async () => { await server.close(); });
test.use({ ...WORLD_USE, viewport: { width: 1280, height: 900 } });

type Runner = { moves: Array<{ id: string; body: any }>; stops: string[]; streams: string[]; lists: number; offline: boolean };
const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });

async function routeRunner(page: Page, rn: Runner) {
  await page.route(`${RUNNER}/**`, async (r: Route) => {
    const req = r.request();
    const u = new URL(req.url());
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST' } });
    if (u.pathname === '/cameras') { rn.lists++; return r.fulfill(json({ cameras: CAMS })); }
    if (u.pathname === '/still.svg') return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: PICTURE });
    if (u.pathname === '/clip.mp4') return r.fulfill({ status: 200, contentType: 'video/mp4', body: '' });
    const m = u.pathname.match(/^\/cam\/([0-9a-f]+)\/(stream|move|stop)$/);
    if (m && m[2] === 'stream') {
      rn.streams.push(`${m[1]}?t=${u.searchParams.get('t')}`);
      if (rn.offline) return r.fulfill(json({ error: 'camera_offline' }, 504));
      return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: PICTURE });
    }
    if (m && req.headers()['authorization'] !== 'Bearer pass-1') return r.fulfill(json({ error: 'unauthorized' }, 401));
    if (m && m[2] === 'move') { rn.moves.push({ id: m[1], body: JSON.parse(req.postData() || '{}') }); return r.fulfill(json({ ok: true })); }
    if (m && m[2] === 'stop') { rn.stops.push(m[1]); return r.fulfill(json({ ok: true })); }
    return r.fulfill(json({ error: 'not_found' }, 404));
  });
}

/** Marks Mayfield a strip mall (properties.is_strip_mall) everywhere the world serves it. */
function markStripMall(world: World, on = true) {
  for (const p of world.allProperties) if (p.id === MAYFIELD.id) p.is_strip_mall = on;
  for (const r of (world.tables.properties ?? []) as Array<Record<string, unknown>>) if (r.id === MAYFIELD.id) r.is_strip_mall = on;
  for (const r of world.boots.properties) if (r.id === MAYFIELD.id) r.is_strip_mall = on;
  // /auth/me says it too (services/auth_me.py), and the property page lays that row over the table's.
  for (const r of (world.authMe.properties ?? []) as Array<Record<string, unknown>>) if (r.id === MAYFIELD.id) r.is_strip_mall = on;
}

/** Signs in as `who` with the cameras connected (or not), fakes the runner, opens `path`. Mayfield is a strip mall unless `mall: false`. */
async function open(page: Page, who: Who, pathname: string, { connected = true, mall = true } = {}): Promise<{ world: World; rn: Runner }> {
  const world = createWorld(who);
  if (connected) world.boots.cameraRunner = RUNNER;
  markStripMall(world, mall);
  const rn: Runner = { moves: [], stops: [], streams: [], lists: 0, offline: false };
  await signIn(page, world);
  await mockBackend(page, world);
  await routeRunner(page, rn); // after the world's routes, so it wins for the runner's origin
  // The strip mall cameras are on the Enforcement tab's Properties tab.
  await page.addInitScript(() => { if (!localStorage.getItem('lotlogic_enf_tab')) localStorage.setItem('lotlogic_enf_tab', 'properties'); });
  await page.goto(`${server.origin}${pathname}`);
  return { world, rn };
}

const nav = (page: Page) => page.getByRole('tablist', { name: 'Main navigation' }).getByRole('tab');
const adminScreen = (page: Page) => page.getByTestId('property-office-admin');
const more = (page: Page) => adminScreen(page).locator('.ot-head').getByRole('button', { name: 'More', exact: true });
const menu = (page: Page) => page.getByTestId('pp-more-menu');
const live = (page: Page) => page.getByLabel('Live', { exact: true });

test.describe('Live cameras @desktop-only', () => {
  test('there is no Cameras tab any more', async ({ page }) => {
    await open(page, 'admin', '/app');
    await expect(nav(page)).toHaveText(['Properties', 'Money', 'Admin', 'Enforcement', 'Account'], { timeout: 30_000 });
  });

  test('a LotLogic admin opens a property → More → Live cameras, watches it live and steps it', async ({ page }) => {
    const { rn } = await open(page, 'admin', `/app?property=${MAYFIELD.id}`);
    await expect(adminScreen(page)).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => rn.lists).toBe(1);
    await more(page).click();
    await expect(menu(page).getByRole('button').last()).toHaveText(/^Live cameras/);
    await menu(page).getByRole('button', { name: /^Live cameras/ }).click();
    const panel = page.getByTestId('pp-panel-cameras');
    await expect(panel.getByRole('heading', { level: 2, name: 'Live cameras' })).toBeVisible();

    // Only this property's cameras; the first plays at once with the pass in the URL.
    await expect(panel.getByTestId('camera-pick')).toHaveText(['Main', 'Dumpster']);
    await expect(live(page)).toBeVisible({ timeout: 30_000 });
    expect(rn.streams.at(-1)).toMatch(/^18ef3c3ef671\?t=pass-1/);

    await page.getByTestId('ptz-right').click();
    await expect.poll(() => rn.moves.length).toBe(1);
    expect(rn.moves[0]).toEqual({ id: '18ef3c3ef671', body: { x: 0.15, y: 0, ms: 100 } });
    await page.getByText('Big steps').click();
    await page.getByTestId('ptz-up').click();
    await expect.poll(() => rn.moves.length).toBe(2);
    expect(rn.moves[1].body).toEqual({ x: 0, y: 0.3, ms: 300 });
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect.poll(() => rn.stops).toEqual(['18ef3c3ef671']);

    // The other camera: its own stream; moves go to it.
    await panel.getByTestId('camera-pick').filter({ hasText: 'Dumpster' }).click();
    await expect.poll(() => rn.streams.at(-1)).toMatch(/^18ef3c11ce77\?t=pass-1/);
    await page.getByTestId('ptz-left').click();
    await expect.poll(() => rn.moves.at(-1)?.id).toBe('18ef3c11ce77');

    // Back to the property.
    await panel.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.getByTestId('pp-panel-cameras')).toHaveCount(0);
  });

  test('under Live cameras, the admin sees the property\'s dumpster motion recordings, with or without an office screen', async ({ page }) => {
    // Owner, 2026-12-18: every dumpster camera records its motion "even if there is no management tab".
    const { world } = await open(page, 'admin', `/app?property=${MAYFIELD.id}`);
    const asked: string[] = [];
    world.overrides.push({
      url: /functions\/v1\/office-cameras\/motion/,
      respond: ({ url }) => {
        asked.push(url.searchParams.get('property_id') || '');
        return { json: { ok: true, events: [
          { at: new Date(world.now.getTime() - 9 * 60_000).toISOString(), camera_id: '18ef3c11ce77', url: `${RUNNER}/still.svg`, clip_url: `${RUNNER}/clip.mp4` },
        ] } };
      },
    });
    await expect(adminScreen(page)).toBeVisible({ timeout: 30_000 });
    await more(page).click();
    await menu(page).getByRole('button', { name: /^Live cameras/ }).click();
    const motion = page.getByTestId('pp-panel-cameras').getByTestId('camera-motion');
    await expect(motion.getByRole('heading', { name: 'Motion' })).toBeVisible({ timeout: 30_000 });
    await motion.locator('button.ocs-shot').click();
    await expect(motion.getByTestId('ocs-video')).toHaveAttribute('src', `${RUNNER}/clip.mp4`);
    expect(asked).toEqual([MAYFIELD.id]);
  });

  test('a strip mall: a Do not tow list instead of Parking passes, kept by LotLogic; no QR codes', async ({ page }) => {
    await open(page, 'admin', `/app?property=${MAYFIELD.id}`);
    await expect(adminScreen(page)).toBeVisible({ timeout: 30_000 });
    await more(page).click();
    await expect(menu(page).getByRole('button')).toHaveText([/^Settings/, /^Requests/, /^Do not tow list/, /^History/, /^Request enforcement/, /^Live cameras/]);
    await menu(page).getByRole('button', { name: /^Do not tow list/ }).click();
    const panel = page.getByTestId('pp-panel-dnt');
    await expect(panel.getByRole('heading', { level: 2, name: 'Do not tow list' })).toBeVisible();
    await expect(panel.getByTestId('dnt-empty')).toBeVisible({ timeout: 30_000 });

    await panel.getByTestId('dnt-plate').fill('abc-123');
    await panel.getByTestId('dnt-note').fill("Store owner's car");
    await panel.getByTestId('dnt-add').click();
    await expect(panel.getByTestId('dnt-row')).toHaveCount(1);
    await expect(panel.getByTestId('dnt-row')).toContainText('ABC123');
    await expect(panel.getByTestId('dnt-row')).toContainText("Store owner's car");
    await expect(panel.getByTestId('dnt-plate')).toHaveValue('');

    await panel.getByRole('button', { name: 'Remove ABC123 from the do-not-tow list' }).click();
    await expect(panel.getByTestId('dnt-empty')).toBeVisible();

    // Settings: no QR codes and no parking rules at a strip mall.
    await panel.getByRole('button', { name: 'Back', exact: true }).click();
    await more(page).click();
    await menu(page).getByRole('button', { name: /^Settings/ }).click();
    const settings = page.getByTestId('pp-panel-settings');
    await expect(settings.getByRole('heading', { level: 2, name: 'Settings' })).toBeVisible();
    await expect(settings.locator('.pd-qr-tile')).toHaveCount(0);
    await expect(settings.getByText('Parking rules')).toHaveCount(0);
  });

  test('not a strip mall: Parking passes as before, no Do not tow list', async ({ page }) => {
    await open(page, 'admin', `/app?property=${MAYFIELD.id}`, { mall: false });
    await expect(adminScreen(page)).toBeVisible({ timeout: 30_000 });
    await more(page).click();
    await expect(menu(page)).toContainText('Parking passes');
    await expect(menu(page)).not.toContainText('Do not tow');
  });

  test('a strip mall with cameras has a Cameras button in the header: one tap in, one tap out', async ({ page }) => {
    const { rn } = await open(page, 'admin', `/app?property=${MAYFIELD.id}`);
    await expect(adminScreen(page)).toBeVisible({ timeout: 30_000 });
    const btn = adminScreen(page).getByTestId('pp-cameras-btn');
    await expect(btn).toBeVisible({ timeout: 30_000 });
    await btn.click();
    await expect(page.getByTestId('pp-panel-cameras')).toBeVisible();
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
    await expect(live(page)).toBeVisible({ timeout: 30_000 });
    expect(rn.streams.at(-1)).toMatch(/^18ef3c3ef671\?t=pass-1/);
    await btn.click();
    await expect(page.getByTestId('pp-panel-cameras')).toHaveCount(0);
  });

  test('no Cameras button where live view does not apply', async ({ page }) => {
    await open(page, 'admin', `/app?property=${MAYFIELD.id}`, { mall: false });
    await expect(adminScreen(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('pp-cameras-btn')).toHaveCount(0);
  });

  test('another property that is not a strip mall (it has a camera) has no Live cameras in More', async ({ page }) => {
    await open(page, 'admin', `/app?property=${VOLAIRE.id}`);
    await expect(adminScreen(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await more(page).click();
    await expect(menu(page)).not.toContainText(/camera/i);
  });

  test('not a strip mall: no Live cameras in More, even with cameras there', async ({ page }) => {
    const { rn } = await open(page, 'admin', `/app?property=${MAYFIELD.id}`, { mall: false });
    await expect(adminScreen(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await more(page).click();
    await expect(menu(page)).not.toContainText(/camera/i);
    expect(rn.lists).toBe(0); // the cameras are never even asked about
  });

  test('a LotLogic admin turns Strip mall on and off from the Properties panel', async ({ page }) => {
    const { world } = await open(page, 'admin', '/app', { mall: false });
    await page.getByTestId('ap-row').filter({ has: page.locator('td.ap-name', { hasText: MAYFIELD.name }) }).click({ timeout: 30_000 });
    const fact = page.getByTestId('ap-panel').locator('.ap-fact', { hasText: 'Strip mall' });
    await expect(fact.locator('.ap-fact-v')).toHaveText('No');
    await fact.getByTestId('ap-strip-mall').click();
    await expect(fact.locator('.ap-fact-v')).toHaveText('Yes · do-not-tow list, no passes');
    await expect(page.getByTestId('ap-panel').getByRole('button', { name: 'Copy resident link' })).toHaveCount(0);
    expect(world.allProperties.find((p) => p.id === MAYFIELD.id)?.is_strip_mall).toBe(true);
    await fact.getByTestId('ap-strip-mall').click();
    await expect(fact.locator('.ap-fact-v')).toHaveText('No');
    expect(world.allProperties.find((p) => p.id === MAYFIELD.id)?.is_strip_mall).toBe(false);
  });

  test('cameras not connected yet: no Live cameras in More', async ({ page }) => {
    await open(page, 'admin', `/app?property=${MAYFIELD.id}`, { connected: false });
    await expect(adminScreen(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await more(page).click();
    await expect(menu(page)).not.toContainText(/camera/i);
  });

  test('a LotLogic agent opens a strip mall\'s cameras from the Strip mall cameras card', async ({ page }) => {
    const { rn } = await open(page, 'agent', '/app');
    await expect(nav(page)).toHaveText(['Enforcement', 'Account'], { timeout: 30_000 });
    // The cameras live in their own card, not on the agent's property list.
    await expect(page.getByTestId('enf-property').getByTestId('enf-live-cameras')).toHaveCount(0);
    const prop = page.getByTestId('enf-cam-property').filter({ hasText: MAYFIELD.name });
    await prop.getByTestId('enf-live-cameras').click();
    await expect(prop.getByTestId('camera-pick')).toHaveText(['Main', 'Dumpster']);
    await expect(live(page)).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('ptz-down').click();
    await expect.poll(() => rn.moves.at(-1)).toEqual({ id: '18ef3c3ef671', body: { x: 0, y: -0.15, ms: 100 } });
    await prop.getByTestId('enf-live-cameras').click(); // Close cameras
    await expect(page.getByTestId('live-cameras')).toHaveCount(0);
  });

  test('every agent sees every strip mall with cameras, even one they are not assigned to', async ({ page }) => {
    const world = createWorld('agent');
    world.boots.cameraRunner = RUNNER;
    markStripMall(world);
    for (const p of world.allProperties) if (p.id === VOLAIRE.id) p.is_strip_mall = true; // not the agent's
    const rn: Runner = { moves: [], stops: [], streams: [], lists: 0, offline: false };
    await signIn(page, world);
    await mockBackend(page, world);
    await routeRunner(page, rn);
    await page.addInitScript(() => { if (!localStorage.getItem('lotlogic_enf_tab')) localStorage.setItem('lotlogic_enf_tab', 'properties'); });
    await page.goto(`${server.origin}/app`);
    const card = page.getByTestId('enf-strip-mall-cameras');
    await expect(card.getByTestId('enf-cam-property')).toHaveCount(2, { timeout: 30_000 });
    await expect(card.getByTestId('enf-cam-property').filter({ hasText: VOLAIRE.name })).toHaveCount(1);
    await card.getByTestId('enf-cam-property').filter({ hasText: VOLAIRE.name }).getByTestId('enf-live-cameras').click();
    await expect(live(page)).toBeVisible({ timeout: 30_000 });
    expect(rn.streams.at(-1)).toMatch(/^18ef3cd016f9\?t=pass-1/);
  });

  test('a camera that does not answer says so and can be retried', async ({ page }) => {
    const { rn } = await open(page, 'agent', '/app');
    rn.offline = true;
    await page.getByTestId('enf-live-cameras').click({ timeout: 30_000 });
    await expect(page.getByText("The camera isn't answering.")).toBeVisible({ timeout: 30_000 });
    rn.offline = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(live(page)).toBeVisible();
  });

  test('the stream stops when the page goes to the background, and resumes on request', async ({ page }) => {
    const { rn } = await open(page, 'agent', '/app');
    await page.getByTestId('enf-live-cameras').click({ timeout: 30_000 });
    await expect(live(page)).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByText('Paused to save data.')).toBeVisible();
    await expect(page.getByTestId('camera-stream')).toHaveCount(0);
    await expect(page.getByTestId('ptz-right')).toBeDisabled();
    const before = rn.streams.length;
    await page.getByTestId('camera-resume').click();
    await expect(live(page)).toBeVisible();
    expect(rn.streams.length).toBe(before + 1);
  });

  test('not a strip mall: the agent sees no camera button', async ({ page }) => {
    const { rn } = await open(page, 'agent', '/app', { mall: false });
    await expect(page.getByTestId('enf-property').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('enf-live-cameras')).toHaveCount(0);
    expect(rn.lists).toBe(0);
  });

  test('cameras not connected yet: the agent sees no camera button', async ({ page }) => {
    await open(page, 'agent', '/app', { connected: false });
    await expect(page.getByTestId('enf-property').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('enf-live-cameras')).toHaveCount(0);
  });
});

// Owner, 2026-12-15: "I want a full screen mode on these cams and the zoom function". The cameras have no
// zoom lens (lib/cameras.js), so zoom scales the picture on the screen: + / -, the level (back to 1x), a
// double tap, a pinch, and a drag to look around while zoomed. Full screen covers the window.
test.describe('Camera full screen and zoom', () => {
  const layer = (page: Page) => page.getByTestId('camera-zoom-layer');
  const frame = (page: Page) => page.locator('.cam-frame');
  const openCams = async (page: Page) => {
    const opened = await open(page, 'agent', '/app');
    await page.getByTestId('enf-live-cameras').click({ timeout: 30_000 });
    await expect(live(page)).toBeVisible({ timeout: 30_000 });
    return opened;
  };

  test('zoom by the buttons, a double click and a drag @desktop-only', async ({ page }) => {
    const { rn } = await openCams(page);
    const level = page.getByTestId('camera-zoom-level');
    await expect(level).toHaveText('1×');
    await expect(page.getByTestId('camera-zoom-out')).toBeDisabled();
    await page.getByTestId('camera-zoom-in').click();
    await expect(level).toHaveText('1.5×');
    await expect(layer(page)).toHaveAttribute('style', /scale\(1\.5\)/);
    for (const want of ['2×', '3×', '4×']) {
      await page.getByTestId('camera-zoom-in').click();
      await expect(level).toHaveText(want);
    }
    await expect(page.getByTestId('camera-zoom-in')).toBeDisabled();
    await page.getByTestId('camera-zoom-out').click();
    await expect(level).toHaveText('3×');
    // The level button goes back to the whole picture.
    await level.click();
    await expect(level).toHaveText('1×');
    await expect(layer(page)).toHaveAttribute('style', /transform: none/);

    // Double click on the middle: 2x on that spot; drag to look left; double click again: whole picture.
    const box = (await frame(page).boundingBox())!;
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    await page.mouse.dblclick(cx, cy);
    await expect(level).toHaveText('2×');
    await expect(layer(page)).toHaveAttribute('style', /scale\(2\) translate\(0%, 0%\)/);
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + box.width / 2, cy, { steps: 5 });
    await page.mouse.up();
    // Dragged right as far as it goes: the picture's left edge, never past it.
    await expect(layer(page)).toHaveAttribute('style', /scale\(2\) translate\(25%, 0%\)/);
    await page.mouse.dblclick(cx, cy);
    await expect(level).toHaveText('1×');
    expect(rn.moves).toEqual([]); // zooming never moves the camera
  });

  test('full screen covers the window, still steps the camera, and closes', async ({ page }) => {
    const { rn } = await openCams(page);
    const view = page.getByTestId('camera-view');
    await page.getByTestId('camera-full').click();
    await expect(view).toHaveClass(/is-full/);
    await expect(page.getByRole('dialog', { name: /full screen/ })).toBeVisible();
    const vp = page.viewportSize()!;
    const box = (await view.boundingBox())!;
    expect(Math.round(box.width)).toBe(vp.width);
    expect(Math.round(box.height)).toBe(vp.height);
    // The picture stays 16:9 and as wide as fits.
    const pic = (await layer(page).boundingBox())!;
    expect(Math.abs(pic.width / pic.height - 16 / 9)).toBeLessThan(0.02);
    expect(Math.round(Math.min(pic.width, vp.width))).toBe(Math.round(pic.width));

    await page.getByTestId('ptz-right').click();
    await expect.poll(() => rn.moves.length).toBe(1);
    await page.getByTestId('camera-zoom-in').click();
    await expect(page.getByTestId('camera-zoom-level')).toHaveText('1.5×');

    await page.getByRole('button', { name: 'Exit full screen' }).click();
    await expect(view).not.toHaveClass(/is-full/);
    await expect(live(page)).toBeVisible();
  });

  test('Escape leaves full screen @desktop-only', async ({ page }) => {
    await openCams(page);
    await page.getByTestId('camera-full').click();
    await expect(page.getByTestId('camera-view')).toHaveClass(/is-full/);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('camera-view')).not.toHaveClass(/is-full/);
  });
});

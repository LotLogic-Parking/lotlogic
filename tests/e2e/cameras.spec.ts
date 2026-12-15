/**
 * The Cameras tab (frontend/src/pages/CamerasPage.jsx): live view and pan/tilt of the PTZ cameras.
 *
 * Owner, 2026-12-14: "get a ptz live view tab integrated in the enforcement portal". LotLogic's admins
 * and agents see it beside Enforcement. The page gets a pass from boot-portal (GET camera-pass), then
 * talks to the camera runner with it: GET /cameras, an MJPEG <img> at /cam/<id>/stream?t=, POST moves.
 *
 * Self-contained: the runner and boot-portal are fakes. With CAMERA_RUNNER_URL + CAMERA_PASS set (a real
 * runner, e.g. one on this PC through the Simbase tunnel), the "real runner" test points the page at it
 * instead and takes a screenshot of the live picture; it moves nothing.
 */
import path from 'node:path';
import fs from 'node:fs';
import { test, expect, type Page, type Route } from '@playwright/test';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const SHOTS = path.resolve(__dirname, '../test-results/camera-screens');
const PORTAL = 'https://nzdkoouoaedbbccraoti.supabase.co/functions/v1/boot-portal';
const API = 'https://lotlogic-backend-production.up.railway.app';
const RUNNER = 'https://runner.test';
const REAL_URL = process.env.CAMERA_RUNNER_URL || '';
const REAL_PASS = process.env.CAMERA_PASS || '';
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'm1' })}.sig`;
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><rect width="16" height="9" fill="#345"/></svg>';
const CAMS = [
  { id: '18ef3c3ef671', site: '3027 North Tryon', name: 'Main', ptz: true },
  { id: '18ef3c11ce77', site: '3027 North Tryon', name: 'Dumpster', ptz: true },
  { id: '18ef3cd016f9', site: '5015 North Tryon', name: 'Main', ptz: true },
];

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => {
  server = await buildAndServeFrontend(FRONTEND_DIR, REAL_URL ? { port: 8779 } : {});
  fs.mkdirSync(SHOTS, { recursive: true });
});
test.afterAll(async () => { await server.close(); });
test.use({ viewport: { width: 390, height: 844 } });

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });

type World = { passes: number; moves: Array<{ id: string; body: any }>; stops: string[]; streams: string[]; passStatus: number; offline: boolean };

async function open(page: Page, as: 'agent' | 'tow' | 'admin', w: World, runner = RUNNER, token = 'pass-1') {
  const agent = as !== 'admin';
  const session = agent
    ? { _token: JWT, _role: 'partner', id: 'll', email: 'dana@example.com', member_id: 'm1', member_role: 'driver', member_name: 'Dana Reyes', company_name: as === 'tow' ? 'NMLD Towing' : 'LotLogic', business_name: 'LotLogic', _ts: Date.now() }
    : { _token: JWT, _role: 'owner', id: 'o1', email: 'gabriel@lotlogicparking.com', name: 'Gabe', is_platform_admin: true, is_admin: true, email_verified: true, _ts: Date.now() };
  const authMe = agent
    ? { type: 'partner', id: 'll', email: 'dana@example.com', company_name: session.company_name, display_name: session.company_name, is_admin: false, is_platform_admin: false, lots: [], properties: [],
      member: { id: 'm1', name: 'Dana Reyes', role: 'driver', properties: [], admin_names: [] } }
    : { type: 'owner', id: 'o1', email: 'gabriel@lotlogicparking.com', name: 'Gabe', is_admin: true, is_platform_admin: true, email_verified: true, lots: [], properties: [] };
  await page.addInitScript(([s]) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('lotlogic_session', s); localStorage.setItem('lotlogic_tab', 'cameras'); sessionStorage.setItem('seeded', '1');
    }
  }, [JSON.stringify(session)]);
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.route((u) => u.href.startsWith(API) || /supabase\.co\/(rest|auth)\//.test(u.href), (r: Route) => {
    const u = new URL(r.request().url());
    if (u.href.startsWith(API) && u.pathname === '/auth/me') return r.fulfill(json(authMe));
    return r.fulfill(json(u.pathname.includes('/rest/') ? [] : {}));
  });
  await page.route(`${PORTAL}/**`, (r) => {
    const route = new URL(r.request().url()).pathname.split('/').pop();
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    if (route === 'camera-pass') {
      w.passes++;
      if (w.passStatus !== 200) return r.fulfill(json({ ok: false, error: 'cameras_not_set_up', message: "The cameras aren't connected yet." }, w.passStatus));
      return r.fulfill(json({ ok: true, url: runner, token, expires_at: new Date(Date.now() + 15 * 60_000).toISOString() }));
    }
    return r.fulfill(json({ ok: true, placements: [], properties: [], me: null }));
  });
  if (runner === RUNNER) {
    await page.route(`${RUNNER}/**`, async (r) => {
      const req = r.request();
      const u = new URL(req.url());
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST' } });
      const auth = req.headers()['authorization'] || '';
      if (u.pathname === '/cameras') return r.fulfill(json({ cameras: CAMS }));
      const m = u.pathname.match(/^\/cam\/([0-9a-f]+)\/(stream|move|stop)$/);
      if (m && m[2] === 'stream') {
        w.streams.push(`${m[1]}?t=${u.searchParams.get('t')}`);
        if (w.offline) return r.fulfill(json({ error: 'camera_offline' }, 504));
        return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: PICTURE });
      }
      if (m && auth !== `Bearer ${token}`) return r.fulfill(json({ error: 'unauthorized' }, 401));
      if (m && m[2] === 'move') { w.moves.push({ id: m[1], body: JSON.parse(req.postData() || '{}') }); return r.fulfill(json({ ok: true })); }
      if (m && m[2] === 'stop') { w.stops.push(m[1]); return r.fulfill(json({ ok: true })); }
      return r.fulfill(json({ error: 'not_found' }, 404));
    });
  }
  await page.goto(`${server.origin}/app`);
}

const nav = (page: Page) => page.getByRole('tablist', { name: 'Main navigation' }).getByRole('tab');
const world = (): World => ({ passes: 0, moves: [], stops: [], streams: [], passStatus: 200, offline: false });

test.describe('Cameras tab', () => {
  test.skip(!!REAL_URL, 'pointed at a real runner: only the real-runner test runs');

  test('a LotLogic agent watches a camera live and steps it with the arrows', async ({ page }) => {
    const w = world();
    await open(page, 'agent', w);
    await expect(nav(page)).toHaveText(['Enforcement', 'Cameras', 'Account']);
    await expect(page.getByTestId('cameras-page')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('3027 North Tryon')).toBeVisible();
    await expect(page.getByText('5015 North Tryon')).toBeVisible();
    // The first camera plays at once, with the pass in the URL.
    await expect(page.getByTestId('camera-stream')).toBeVisible();
    await expect(page.getByLabel('Live', { exact: true })).toBeVisible();
    expect(w.streams).toEqual(['18ef3c3ef671?t=pass-1']);

    await page.getByTestId('ptz-right').click();
    await expect.poll(() => w.moves.length).toBe(1);
    expect(w.moves[0]).toEqual({ id: '18ef3c3ef671', body: { x: 0.15, y: 0, ms: 100 } });
    await page.getByText('Big steps').click();
    await page.getByTestId('ptz-up').click();
    await expect.poll(() => w.moves.length).toBe(2);
    expect(w.moves[1].body).toEqual({ x: 0, y: 0.3, ms: 300 });
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect.poll(() => w.stops).toEqual(['18ef3c3ef671']);

    // Another camera: its own stream; moves go to it.
    await page.getByTestId('camera-pick').filter({ hasText: 'Main' }).nth(1).click();
    await expect.poll(() => w.streams.at(-1)).toBe('18ef3cd016f9?t=pass-1');
    await page.getByTestId('ptz-left').click();
    await expect.poll(() => w.moves.at(-1)?.id).toBe('18ef3cd016f9');
    expect(w.passes).toBe(1); // one pass, reused while fresh
    await page.screenshot({ path: path.join(SHOTS, 'cameras-agent.png'), fullPage: true });
  });

  test('a camera that does not answer says so and can be retried', async ({ page }) => {
    const w = world();
    w.offline = true;
    await open(page, 'agent', w);
    await expect(page.getByText("The camera isn't answering.")).toBeVisible({ timeout: 30_000 });
    w.offline = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByLabel('Live', { exact: true })).toBeVisible();
  });

  test('the stream stops when the tab goes to the background, and resumes on request', async ({ page }) => {
    const w = world();
    await open(page, 'agent', w);
    await expect(page.getByLabel('Live', { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByText('Paused to save data.')).toBeVisible();
    await expect(page.getByTestId('camera-stream')).toHaveCount(0);
    await expect(page.getByTestId('ptz-right')).toBeDisabled();
    await page.getByTestId('camera-resume').click();
    await expect(page.getByLabel('Live', { exact: true })).toBeVisible();
    expect(w.streams.length).toBe(2);
  });

  test('when the cameras are not connected yet the tab says so', async ({ page }) => {
    const w = world();
    w.passStatus = 503;
    await open(page, 'agent', w);
    await expect(page.getByText("The cameras aren't connected yet.")).toBeVisible({ timeout: 30_000 });
  });

  test('a LotLogic admin has the tab beside Enforcement', async ({ page }) => {
    const w = world();
    await open(page, 'admin', w);
    await expect(nav(page)).toHaveText(['Properties', 'Money', 'Admin', 'Enforcement', 'Cameras', 'Account'], { timeout: 30_000 });
    await expect(page.getByTestId('cameras-page')).toBeVisible();
  });

  test("a tow company's team does not get the tab", async ({ page }) => {
    const w = world();
    await open(page, 'tow', w);
    await expect(nav(page).first()).toBeVisible({ timeout: 30_000 });
    await expect(nav(page).filter({ hasText: 'Cameras' })).toHaveCount(0);
    await expect(page.getByTestId('cameras-page')).toHaveCount(0);
    expect(w.passes).toBe(0);
  });
});

test('real runner: live picture from every camera', async ({ page }) => {
  test.skip(!REAL_URL || !REAL_PASS, 'set CAMERA_RUNNER_URL and CAMERA_PASS to run against a real runner');
  test.setTimeout(120_000);
  const w = world();
  await open(page, 'agent', w, REAL_URL, REAL_PASS);
  const picks = page.getByTestId('camera-pick');
  await expect(picks.first()).toBeVisible({ timeout: 30_000 });
  const n = await picks.count();
  for (let i = 0; i < n; i++) {
    await picks.nth(i).click();
    await expect(page.getByLabel('Live', { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(SHOTS, `real-${i}.png`) });
  }
});

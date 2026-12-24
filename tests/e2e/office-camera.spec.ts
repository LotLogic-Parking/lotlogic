/**
 * A property office's own PTZ camera on Today (frontend/src/pages/office/OfficeCameraSheet.jsx).
 *
 * Owner, 2026-12-18: at Norman Lofts the property manager gets a "Dumpster" button beside Hold a car,
 * Request a tow and Pause enforcement, connected to the O-KAM PTZ camera behind the LASTCOW router
 * ("like we do in the 5015 North Tryon lot"), and can pull the camera's motion-flagged events.
 *
 * The office asks the office-cameras edge function: GET cameras (always 200), GET pass (a runner pass
 * scoped to its property), GET motion (each event's still and one-minute clip). Built on the mock world with a fake
 * runner; no backend, no logins, no production data.
 */
import path from 'node:path';
import { test, expect, type Route } from '@playwright/test';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';
import { PHOTO_ORIGIN, PROPERTIES, WORLD_USE, createWorld, enter, problems } from '../fixtures/dashboardWorld';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const RUNNER = 'https://runner.test';
const M = PROPERTIES.mayfield;
const DUMPSTER = { id: '18ef3c73648c', name: 'Dumpster', property_id: M.id, ptz: true };
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><rect width="16" height="9" fill="#345"/></svg>';

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); });
test.afterAll(async () => { await server.close(); });
test.use({ ...WORLD_USE, viewport: { width: 1280, height: 900 } });

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });

test('the office opens its Dumpster camera from Today: live view, pan/tilt, motion pictures', async ({ page }) => {
  const world = createWorld('officeCameras');
  const asked: string[] = [];
  world.overrides.push({
    url: /functions\/v1\/office-cameras\//,
    respond: ({ url }) => {
      const r = url.pathname.split('/').pop()!;
      asked.push(`${r}:${url.searchParams.get('property_id')}`);
      if (r === 'cameras') return { json: { ok: true, cameras: [DUMPSTER] } };
      if (r === 'pass') return { json: { ok: true, url: RUNNER, token: 'office-pass', expires_at: new Date(Date.now() + 15 * 60_000).toISOString() } };
      return { json: { ok: true, events: [
        { at: new Date(world.now.getTime() - 20 * 60_000).toISOString(), camera_id: DUMPSTER.id, url: `${PHOTO_ORIGIN}/entry/MOTION1.svg`, clip_url: `${RUNNER}/clips/one.mp4` },
        { at: new Date(world.now.getTime() - 26 * 3600_000).toISOString(), camera_id: DUMPSTER.id, url: `${PHOTO_ORIGIN}/entry/MOTION2.svg` },
      ] } };
    },
  });
  const moves: unknown[] = [];
  const runnerAuth: string[] = [];
  const goto = await enter(page, server.origin, world, { clock: true });
  await page.route(`${RUNNER}/**`, async (r: Route) => {
    const req = r.request();
    const u = new URL(req.url());
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST' } });
    runnerAuth.push(req.headers()['authorization'] || `t=${u.searchParams.get('t')}`);
    if (u.pathname === '/cameras') return r.fulfill(json({ cameras: [DUMPSTER] }));
    if (u.pathname.endsWith('/stream')) return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: PICTURE });
    if (u.pathname.endsWith('/move')) { moves.push(JSON.parse(req.postData() || '{}')); return r.fulfill(json({ ok: true })); }
    if (u.pathname.endsWith('/stop')) return r.fulfill(json({ ok: true }));
    if (u.pathname.startsWith('/clips/')) return r.fulfill({ status: 200, contentType: 'video/mp4', body: '' });
    return r.fulfill(json({ error: 'not_found' }, 404));
  });
  void goto;

  const actions = page.getByRole('group', { name: 'Actions' });
  await expect(actions.getByRole('button')).toHaveText(['Hold a car', 'Request a tow', 'Pause enforcement', 'Dumpster'], { timeout: 30_000 });
  await actions.getByRole('button', { name: 'Dumpster' }).click();

  const sheet = page.getByTestId('office-camera-sheet');
  await expect(sheet.getByText('Dumpster').first()).toBeVisible();
  await expect(sheet.locator('img[src*="/cam/18ef3c73648c/stream"]')).toBeVisible({ timeout: 30_000 });
  await sheet.getByTestId('ptz-left').click();
  await expect.poll(() => moves.length).toBe(1);
  // The runner is only ever asked with the office's own pass, never boot-portal's.
  expect(runnerAuth.every((a) => a.includes('office-pass'))).toBe(true);

  await expect(sheet.getByRole('heading', { name: 'Motion' })).toBeVisible();
  await expect(sheet.locator('.ocs-shot')).toHaveCount(2);
  await expect(sheet.locator('.ocs-day-label')).toHaveCount(2);
  // The one with a recording plays it in the sheet; the one without opens its still.
  await sheet.locator('button.ocs-shot').click();
  await expect(sheet.getByTestId('ocs-video')).toHaveAttribute('src', `${RUNNER}/clips/one.mp4`);
  await expect(sheet.locator('a.ocs-shot')).toHaveCount(1);
  expect(asked.every((a) => a.endsWith(`:${M.id}`))).toBe(true);
  expect(world.calls.some((c) => c.path.includes('boot-portal/camera-pass'))).toBe(false);
  expect(problems(world)).toEqual({ unhandled: [], consoleErrors: [] });
});

test('no camera at the property: no camera button, and nothing logged', async ({ page }) => {
  const world = await enter(page, server.origin, 'office');
  const actions = page.getByRole('group', { name: 'Actions' });
  await expect(actions.getByRole('button', { name: 'Hold a car' })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => world.calls.filter((c) => c.path.includes('office-cameras/cameras')).length).toBe(1);
  await expect(actions.getByTestId('ot-camera')).toHaveCount(0);
  expect(problems(world)).toEqual({ unhandled: [], consoleErrors: [] });
});

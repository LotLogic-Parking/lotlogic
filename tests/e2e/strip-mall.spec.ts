/**
 * A strip mall's own page (frontend/src/pages/office/StripMallPage.jsx).
 *
 * Owner, 2027-01-02: "a management page for strip mall owners where they can see their cameras and the
 * recordings of the cameras that record, they should also be able to see boots placed on those properties".
 *
 * A strip mall's office (`/auth/me` says `is_strip_mall`) gets Cameras | Boots in place of Today | On Property.
 * Everything comes from the office-cameras edge function: GET cameras, pass, motion (a page at a time) and boots.
 * Built on the mock world with a fake runner; no backend, no logins, no production data.
 */
import path from 'node:path';
import { test, expect, type Route } from '@playwright/test';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';
import { PHOTO_ORIGIN, PROPERTIES, WORLD_USE, createWorld, enter, problems } from '../fixtures/dashboardWorld';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const RUNNER = 'https://runner.test';
const M = PROPERTIES.mayfield;
const MAIN = { id: '18ef3c3ef671', name: 'Main', property_id: M.id, ptz: true };
const DUMPSTER = { id: '18ef3c11ce77', name: 'Dumpster', property_id: M.id, ptz: true };
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><rect width="16" height="9" fill="#345"/></svg>';

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); });
test.afterAll(async () => { await server.close(); });
test.use({ ...WORLD_USE, viewport: { width: 1280, height: 900 } });

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });

test("a strip mall's office sees its cameras, their recordings and the boots on its lot, and no money", async ({ page }) => {
  const world = createWorld('officeCameras');
  world.authMe.properties[0].is_strip_mall = true;
  const ago = (min: number) => new Date(world.now.getTime() - min * 60_000).toISOString();
  const asked: string[] = [];
  world.overrides.push({
    url: /functions\/v1\/office-cameras\//,
    respond: ({ url }) => {
      const r = url.pathname.split('/').pop()!;
      asked.push(`${r}:${url.searchParams.get('property_id')}:${url.searchParams.get('offset') ?? ''}`);
      if (r === 'cameras') return { json: { ok: true, cameras: [MAIN, DUMPSTER] } };
      if (r === 'pass') return { json: { ok: true, url: RUNNER, token: 'office-pass', expires_at: new Date(Date.now() + 15 * 60_000).toISOString() } };
      if (r === 'boots') return { json: { ok: true, boots: [
        { id: 'b1', plate_text: 'KMD4821', plate_state: 'NC', vehicle: 'white Honda Civic', boot_number: '7', state: 'on_car', placed_at: ago(30), removed_at: null,
          photo_url: `${PHOTO_ORIGIN}/entry/BOOT1.svg`, plate_photo_url: `${PHOTO_ORIGIN}/entry/PLATE1.svg` },
        { id: 'b2', plate_text: 'RHT3307', plate_state: null, vehicle: null, boot_number: null, state: 'released', placed_at: ago(90), removed_at: null, photo_url: null, plate_photo_url: null },
        { id: 'b3', plate_text: 'ZRT5512', plate_state: 'SC', vehicle: 'black Nissan Altima', boot_number: null, state: 'removed', placed_at: ago(3 * 1440), removed_at: ago(3 * 1440 - 60),
          photo_url: `${PHOTO_ORIGIN}/entry/BOOT3.svg`, plate_photo_url: null },
      ] } };
      // Recordings, a page at a time: the first page says there are older ones.
      if (url.searchParams.get('offset')) return { json: { ok: true, more: false, events: [
        { at: ago(26 * 60), camera_id: DUMPSTER.id, url: `${PHOTO_ORIGIN}/entry/MOTION3.svg`, clip_url: `${RUNNER}/clips/three.mp4` },
      ] } };
      return { json: { ok: true, more: true, events: [
        { at: ago(20), camera_id: DUMPSTER.id, url: `${PHOTO_ORIGIN}/entry/MOTION1.svg`, clip_url: `${RUNNER}/clips/one.mp4` },
        { at: ago(45), camera_id: MAIN.id, url: `${PHOTO_ORIGIN}/entry/MOTION2.svg`, clip_url: `${RUNNER}/clips/two.mp4` },
      ] } };
    },
  });
  await enter(page, server.origin, world, { clock: true });
  await page.route(`${RUNNER}/**`, async (r: Route) => {
    const req = r.request();
    const u = new URL(req.url());
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST' } });
    if (u.pathname === '/cameras') return r.fulfill(json({ cameras: [MAIN, DUMPSTER] }));
    if (u.pathname.endsWith('/stream')) return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: PICTURE });
    if (u.pathname.startsWith('/clips/')) return r.fulfill({ status: 200, contentType: 'video/mp4', body: '' });
    return r.fulfill(json({ ok: true }));
  });

  const smp = page.getByTestId('strip-mall-page');
  await expect(smp.getByRole('heading', { name: M.name })).toBeVisible({ timeout: 30_000 });
  // Not the parking-pass office screen.
  await expect(page.getByRole('button', { name: 'Hold a car' })).toHaveCount(0);

  // Cameras: the live view of the first camera, and the recordings with the camera each came from.
  await expect(smp.locator(`img[src*="/cam/${MAIN.id}/stream"]`)).toBeVisible({ timeout: 30_000 });
  await expect(smp.getByRole('heading', { name: 'Recordings' })).toBeVisible();
  await expect(smp.locator('.ocs-shot')).toHaveCount(2);
  await expect(smp.locator('.ocs-shot').first()).toContainText('Dumpster');
  await expect(smp.locator('.ocs-shot').nth(1)).toContainText('Main');
  await smp.getByTestId('ocs-more').click();
  await expect(smp.locator('.ocs-shot')).toHaveCount(3);
  await expect(smp.getByTestId('ocs-more')).toHaveCount(0);
  expect(asked).toContain(`motion:${M.id}:2`);
  await smp.locator('button.ocs-shot').first().click();
  await expect(smp.getByTestId('ocs-video')).toHaveAttribute('src', `${RUNNER}/clips/one.mp4`);

  // Boots: the switch counts the boots still on cars; the list is newest first, by day.
  const bootsTab = smp.getByRole('button', { name: /^Boots/ });
  await expect(bootsTab).toHaveText('Boots · 2 on cars');
  await bootsTab.click();
  await expect(smp.getByTestId('smp-boots-headline')).toHaveText('2 boots are on cars right now.');
  const boots = smp.getByTestId('smp-boot');
  await expect(boots).toHaveCount(3);
  await expect(boots.nth(0)).toContainText('KMD4821 (NC)');
  await expect(boots.nth(0)).toContainText('white Honda Civic');
  await expect(boots.nth(0)).toContainText('Boot No. 7');
  await expect(boots.nth(0)).toContainText('On the car');
  await expect(boots.nth(0).locator('img')).toHaveCount(2);
  await expect(boots.nth(1)).toContainText('Cleared to come off');
  await expect(boots.nth(2)).toContainText(/Removed \d/);
  // No fee or amount anywhere on an office screen.
  expect(await smp.innerText()).not.toMatch(/\$|fee|paid|cash/i);

  // Everything was asked of office-cameras for this property; nothing of the parking-pass screens or boot-portal.
  expect(asked.every((a) => a.split(':')[1] === M.id)).toBe(true);
  expect(world.calls.some((c) => /boot-portal|\/apartment\/passes|\/boot-approvals/.test(c.path))).toBe(false);
  expect(problems(world)).toEqual({ unhandled: [], consoleErrors: [] });
});

test('a strip mall with no boots and no recordings says so', async ({ page }) => {
  const world = createWorld('officeCameras');
  world.authMe.properties[0].is_strip_mall = true;
  await enter(page, server.origin, world, { clock: true });
  const smp = page.getByTestId('strip-mall-page');
  await expect(smp.getByText("The cameras aren't connected yet.")).toBeVisible({ timeout: 30_000 });
  await expect(smp.getByText('No motion yet.')).toBeVisible();
  await smp.getByRole('button', { name: 'Boots' }).click();
  await expect(smp.getByTestId('smp-boots-headline')).toHaveText('No boot has been placed on this property yet.');
  // The sample world has no camera runner: the pass is a 503, which the browser logs.
  expect(problems(world, ['office-cameras/pass'])).toEqual({ unhandled: [], consoleErrors: [] });
});

/**
 * The tow truck's ETA page (owner, 2026-12-24): the tow company replies YES to a tow request, the reply links to
 * lotlogicparking.com/eta?t=<token>, and one tap shares the phone's location with boot-portal /tow-eta.
 * The page is served from this branch's frontend build; boot-portal is faked.
 */
import path from 'node:path';
import { test, expect, type Route } from '@playwright/test';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const API = 'https://nzdkoouoaedbbccraoti.supabase.co/functions/v1/boot-portal/tow-eta';
const T = 'a'.repeat(32);
let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); });
test.afterAll(async () => { await server.close(); });

test.describe('tow ETA page @desktop-only', () => {
  test('shows the car, shares the location in one tap, and says the ETA', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 35.2271, longitude: -80.8431 });
    const posts: any[] = [];
    await page.route(`${API}**`, async (r: Route) => {
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      const req = r.request();
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      const facts = { ok: true, plate: 'VFH3749', property: '5015 North Tryon', address: '5015 North Tryon, Charlotte NC' };
      if (req.method() === 'GET') {
        expect(new URL(req.url()).searchParams.get('t')).toBe(T);
        return r.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(facts) });
      }
      posts.push(req.postDataJSON());
      return r.fulfill({ status: 200, contentType: 'application/json', headers: cors,
        body: JSON.stringify({ ...facts, eta_minutes: 11, arrive_at: new Date(Date.now() + 11 * 60_000).toISOString() }) });
    });
    await page.goto(`${server.origin}/eta.html?t=${T}`);
    await expect(page.locator('#plate')).toHaveText('VFH3749');
    await expect(page.locator('#where')).toHaveText('5015 North Tryon · 5015 North Tryon, Charlotte NC');
    await page.getByRole('button', { name: 'Share my location' }).click();
    await expect(page.getByRole('status')).toContainText('Sent. ETA about 11 min (around ');
    await expect(page.getByRole('button', { name: 'Share my location' })).toBeHidden();
    expect(posts[0]).toMatchObject({ t: T, lat: 35.2271, lon: -80.8431 });
  });

  test('an expired link says so and offers nothing to tap', async ({ page }) => {
    await page.route(`${API}**`, (r) => r.fulfill({ status: 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ ok: false, error: 'link_expired', message: 'This link has expired. Call LotLogic for the location.' }) }));
    await page.goto(`${server.origin}/eta.html?t=${T}`);
    await expect(page.getByRole('status')).toHaveText('This link has expired. Call LotLogic for the location.');
    await expect(page.getByRole('button', { name: 'Share my location' })).toBeHidden();
  });
});

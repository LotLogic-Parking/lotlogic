/**
 * The Dumpster section (spec 2026-11-25-dumpster-clips, plan Task 5): person-triggered clips from a
 * property's dumpster camera, grouped by Charlotte day, played inline.
 *
 * Self-contained like office-today.spec.ts: builds and serves THIS branch's frontend, starts signed in
 * from a stored session (tests/fixtures/dashboardWorld.ts) and answers every call from the mock world,
 * whose dumpster routes follow the backend contract (lotlogic-backend routers/dumpster_clips.py). The
 * play links point at CLIP_ORIGIN, where the mock serves a 1-second WebM.
 *
 * The world's clock is Mon Nov 16 2026, 2:30 PM in Charlotte: three clips today, two yesterday
 * (Sun Nov 15) and one on Fri Nov 13.
 */
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';
import {
  API_ORIGIN, CLIP_ORIGIN, PARTNERS, PROPERTIES, WORLD_USE,
  apiCall, clipUrl, createWorld, dumpsterClipRows, enter, problems, settle, withDumpster, type World,
} from '../fixtures/dashboardWorld';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const EMPTY = 'No dumpster activity yet. Clips appear here a few minutes after someone is in front of the dumpster camera.';
const CLIP_FAILED = "Couldn't load this clip. Try again.";

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); });
test.afterAll(async () => { await server.close(); });
test.use(WORLD_USE);

const V = PROPERTIES.volaire;
const dumpsterPath = (id = V.id) => `/app?property=${id}&section=dumpster`;
const chips = (page: Page) => page.getByTestId('pd-section-chips');
const tab = (page: Page) => page.getByTestId('dumpster-tab');
const rows = (page: Page) => tab(page).getByTestId('dumpster-clip');
const groups = (page: Page) => tab(page).getByTestId('dumpster-day');
const urlCalls = (world: World) => world.calls.filter((c) => c.handledBy === 'dumpster.url');
const listCalls = (world: World) => world.calls.filter((c) => c.handledBy === 'dumpster.list');
const dumpsterCalls = (world: World) => world.calls.filter((c) => /dumpster-clips/.test(c.path));

/** Chrome logs a failed media load as "Failed to load resource"; the clip-failure tests provoke that on purpose. */
const CLIP_LOAD_FAILURE = new RegExp(`Failed to load resource.*${CLIP_ORIGIN.replace(/\./g, '\\.')}`);

function expectClean(world: World, allow: Array<RegExp | string> = []) {
  expect(problems(world, allow)).toEqual({ unhandled: [], consoleErrors: [] });
}

/** The office's way in: Vehicles, then More, then the chip. */
async function openFromMore(page: Page) {
  await expect(page.getByTestId('office-today')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Vehicles', exact: true }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(chips(page)).toBeVisible();
}

/** The N Style tow company signed in, with Mayfield on its list (and a flag the backend would never send it). */
function partnerWorld(): World {
  const world = createWorld('officeCameras');
  const M = PROPERTIES.mayfield;
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const partner = PARTNERS.nstyle;
  world.session = {
    id: partner.id, email: partner.email, company_name: partner.company_name, business_name: partner.company_name,
    is_admin: false, is_platform_admin: false, _role: 'partner', _expires_in: 604800, email_verified: true,
    _token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: partner.id, partner_id: partner.id })}.mock-signature`,
  };
  const prop = { ...world.authMe.properties[0], role: 'partner', features: { ...world.authMe.properties[0].features, dumpster_clips: true } };
  world.authMe = {
    type: 'partner', id: partner.id, email: partner.email, display_name: partner.company_name, company_name: partner.company_name, phone: partner.phone,
    signup_slug: null, is_admin: false, is_platform_admin: false, pending_joins: 0, pending_properties: 0, lots: [], properties: [prop], member: null,
  };
  world.dumpsterClips[M.id] = dumpsterClipRows(world.now);
  return world;
}

test.describe('Dumpster section @desktop-only', () => {
  test('office admin with a dumpster camera: the chip is under More and the clips are grouped by Charlotte day', async ({ page }) => {
    const world = withDumpster(createWorld('office'), 'volaire');
    await enter(page, server.origin, world);
    await openFromMore(page);
    await chips(page).getByRole('button', { name: 'Dumpster', exact: true }).click();

    await expect(groups(page)).toHaveCount(3);
    await expect(groups(page).getByRole('heading')).toHaveText(['Today', 'Yesterday', 'Fri Nov 13']);
    await expect(rows(page)).toHaveCount(6);
    // Newest first; time in Charlotte, duration m:ss, camera name, Play.
    await expect(groups(page).nth(0).getByTestId('dumpster-clip').nth(0)).toContainText('2:05 PM');
    await expect(groups(page).nth(0).getByTestId('dumpster-clip').nth(0)).toContainText('0:35');
    await expect(groups(page).nth(0).getByTestId('dumpster-clip').nth(0)).toContainText('Dumpster camera');
    await expect(groups(page).nth(0).getByTestId('dumpster-clip').nth(1)).toContainText('12:14 PM');
    await expect(groups(page).nth(0).getByTestId('dumpster-clip').nth(1)).toContainText('0:42');
    await expect(groups(page).nth(1).getByTestId('dumpster-clip').nth(0)).toContainText('11:30 AM');
    await expect(groups(page).nth(1).getByTestId('dumpster-clip').nth(0)).toContainText('1:02');
    await expect(groups(page).nth(2).getByTestId('dumpster-clip')).toContainText('12:30 PM');
    await expect(rows(page).getByRole('button', { name: 'Play' })).toHaveCount(6);
    await expect(page.getByRole('button', { name: 'Load older' })).toHaveCount(0);   // six clips: one page
    // Nothing but the clips on this section.
    await expect(page.getByTestId('office-today')).toHaveCount(0);
    expect(listCalls(world).map((c) => new URL(c.url).search)).toEqual(['']);
    await settle(page, world);
    expectClean(world);
  });

  test('the deep link ?section=dumpster opens it; the chip is a plain one for a platform admin', async ({ page }) => {
    const world = withDumpster(createWorld('admin'), 'volaire');
    await enter(page, server.origin, world, { path: dumpsterPath() });
    await expect(groups(page).first()).toBeVisible({ timeout: 30_000 });
    await expect(chips(page).getByRole('button', { name: 'Dumpster', exact: true })).toBeVisible();
    await expect(rows(page)).toHaveCount(6);
    await settle(page, world);
    expectClean(world);
  });

  test('no flag: no chip, the deep link falls back to Today, and nothing asks for clips', async ({ page }) => {
    const world = createWorld('office');
    await enter(page, server.origin, world, { path: dumpsterPath() });
    await expect(page.getByTestId('office-today')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Vehicles', exact: true }).click();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await expect(chips(page).getByRole('button', { name: 'Requests', exact: true })).toBeVisible();
    await expect(chips(page).getByRole('button', { name: 'Dumpster' })).toHaveCount(0);
    await expect(tab(page)).toHaveCount(0);
    await settle(page, world);
    expect(dumpsterCalls(world)).toEqual([]);
    expectClean(world);
  });

  test('an office manager (not admin) gets no flag, no chip, and the API answers 404', async ({ page }) => {
    const world = createWorld('office');
    world.authMe.properties[0].role = 'manager';
    withDumpster(world, 'volaire');
    expect(world.authMe.properties[0].features.dumpster_clips).toBe(false);
    await enter(page, server.origin, world, { path: dumpsterPath() });
    await expect(page.getByTestId('office-today')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Vehicles', exact: true }).click();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await expect(chips(page).getByRole('button', { name: 'Requests', exact: true })).toBeVisible();
    await expect(chips(page).getByRole('button', { name: 'Dumpster' })).toHaveCount(0);
    expect((await apiCall(page, 'GET', `/properties/${V.id}/dumpster-clips`)).status).toBe(404);
  });

  test('a tow company never gets the chip, even with the flag set, and the API answers 404', async ({ page }) => {
    const world = partnerWorld();
    const M = PROPERTIES.mayfield;
    await enter(page, server.origin, world, { path: `/app?property=${M.id}&section=dumpster` });
    await expect(chips(page)).toBeVisible({ timeout: 30_000 });
    await expect(chips(page).getByRole('button', { name: 'Requests', exact: true })).toBeVisible();
    await expect(chips(page).getByRole('button', { name: 'Dumpster' })).toHaveCount(0);
    await expect(tab(page)).toHaveCount(0);
    expect(dumpsterCalls(world)).toEqual([]);
    expect((await apiCall(page, 'GET', `/properties/${M.id}/dumpster-clips`)).status).toBe(404);
  });

  test('Play shows an inline video from the play link; one clip open at a time', async ({ page }) => {
    const world = withDumpster(createWorld('office'), 'volaire');
    const [first, second] = world.dumpsterClips[V.id];
    await enter(page, server.origin, world, { path: dumpsterPath() });
    await expect(rows(page)).toHaveCount(6, { timeout: 30_000 });

    await rows(page).nth(0).getByRole('button', { name: 'Play' }).click();
    const video = rows(page).nth(0).locator('video');
    await expect(video).toHaveAttribute('src', clipUrl(first.id, 1));
    await expect(video).toHaveAttribute('controls', '');
    await expect(video).toHaveAttribute('playsinline', '');
    await expect(video).toHaveAttribute('preload', 'metadata');
    // The file loads: metadata read, no error, no second link asked for.
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(1);
    await expect(rows(page).nth(0)).not.toContainText(CLIP_FAILED);
    expect(urlCalls(world).map((c) => c.path)).toEqual([`/properties/${V.id}/dumpster-clips/${first.id}/url`]);

    await rows(page).nth(1).getByRole('button', { name: 'Play' }).click();
    await expect(tab(page).locator('video')).toHaveCount(1);
    await expect(rows(page).nth(1).locator('video')).toHaveAttribute('src', clipUrl(second.id, 2));
    await expect(rows(page).nth(0).getByRole('button', { name: 'Play' })).toBeVisible();
    await settle(page, world);
    expectClean(world);
  });

  test('an expired link: the video errors, the link is fetched once more and the clip plays', async ({ page }) => {
    const world = withDumpster(createWorld('office'), 'volaire');
    const [first] = world.dumpsterClips[V.id];
    // The first link has expired by the time the office presses Play (R2 answers 403).
    world.overrides.push({ url: /clips\.lotlogic\.test\/.*[?&]n=1$/, respond: () => ({ status: 403, contentType: 'text/plain', body: 'Request has expired' }) });
    await enter(page, server.origin, world, { path: dumpsterPath() });
    await expect(rows(page)).toHaveCount(6, { timeout: 30_000 });

    await rows(page).nth(0).getByRole('button', { name: 'Play' }).click();
    const video = rows(page).nth(0).locator('video');
    await expect(video).toHaveAttribute('src', clipUrl(first.id, 2));
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(1);
    await expect(rows(page).nth(0)).not.toContainText(CLIP_FAILED);
    expect(urlCalls(world)).toHaveLength(2);
    await settle(page, world);
    expectClean(world, [CLIP_LOAD_FAILURE]);
  });

  test('a clip that fails twice: exactly one refetch, then "Couldn\'t load this clip. Try again."', async ({ page }) => {
    const world = withDumpster(createWorld('office'), 'volaire');
    world.overrides.push({ url: CLIP_ORIGIN, respond: () => ({ status: 403, contentType: 'text/plain', body: 'Request has expired' }) });
    await enter(page, server.origin, world, { path: dumpsterPath() });
    await expect(rows(page)).toHaveCount(6, { timeout: 30_000 });

    await rows(page).nth(0).getByRole('button', { name: 'Play' }).click();
    await expect(rows(page).nth(0)).toContainText(CLIP_FAILED);
    await expect(rows(page).nth(0).locator('video')).toHaveCount(0);
    await settle(page, world);
    expect(urlCalls(world)).toHaveLength(2);   // the first link and exactly one refetch

    // Play again starts over with a fresh link.
    world.overrides.length = 0;
    await rows(page).nth(0).getByRole('button', { name: 'Play' }).click();
    await expect(rows(page).nth(0).locator('video')).toHaveCount(1);
    await expect.poll(() => rows(page).nth(0).locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(1);
    await expect(rows(page).nth(0)).not.toContainText(CLIP_FAILED);
    expect(urlCalls(world)).toHaveLength(3);
    await settle(page, world);
    expectClean(world, [CLIP_LOAD_FAILURE]);
  });

  test('Load older asks with next_before and appends the older page', async ({ page }) => {
    const world = createWorld('office');
    const start = world.now.getTime() - 10 * 60_000;
    // 55 clips, one every 2 hours back from 10 minutes ago: a full page of 50, then 5.
    const clips = Array.from({ length: 55 }, (_, i) => ({
      id: `00000000-0000-4000-8013-${String(i + 1).padStart(12, '0')}`, started_at: new Date(start - i * 2 * 3600_000).toISOString(),
      duration_s: 35, bytes: 6_000_000, camera_name: 'Dumpster camera',
    }));
    withDumpster(world, 'volaire', clips);
    await enter(page, server.origin, world, { path: dumpsterPath() });
    await expect(rows(page)).toHaveCount(50, { timeout: 30_000 });

    await page.getByRole('button', { name: 'Load older' }).click();
    await expect(rows(page)).toHaveCount(55);
    await expect(page.getByRole('button', { name: 'Load older' })).toHaveCount(0);
    const searches = listCalls(world).map((c) => new URL(c.url).searchParams.get('before'));
    expect(searches).toEqual([null, clips[49].started_at]);
    // Older rows land in their own day groups, still newest first.
    const times = await rows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-started-at')));
    expect(times).toEqual(clips.map((c) => c.started_at));
    await settle(page, world);
    expectClean(world);
  });

  test('no clips yet: the empty state, word for word', async ({ page }) => {
    const world = withDumpster(createWorld('office'), 'volaire', []);
    await enter(page, server.origin, world, { path: dumpsterPath() });
    await expect(tab(page).getByTestId('dumpster-empty')).toHaveText(EMPTY, { timeout: 30_000 });
    await expect(rows(page)).toHaveCount(0);
    await settle(page, world);
    expectClean(world);
  });

  test('the list fails to load: an error with Retry, which loads it', async ({ page }) => {
    const world = withDumpster(createWorld('office'), 'volaire');
    world.overrides.push({ method: 'GET', url: new RegExp(`${API_ORIGIN.replace(/\./g, '\\.')}/properties/[^/]+/dumpster-clips(\\?|$)`), respond: () => ({ status: 500, json: { detail: 'boom' } }) });
    await enter(page, server.origin, world, { path: dumpsterPath() });
    await expect(tab(page).getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 30_000 });
    world.overrides.length = 0;   // the backend is back
    await tab(page).getByRole('button', { name: 'Retry' }).click();
    await expect(rows(page)).toHaveCount(6);
    await settle(page, world);
    expectClean(world, [/500 \(Internal Server Error\)/]);
  });
});

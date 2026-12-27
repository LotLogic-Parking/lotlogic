/**
 * Boot requests, the sending side: the Enforcement tab's "Boot requests" section
 * (frontend/src/pages/enforcement/BootRequestsSection.jsx), for a LotLogic boot agent and admin.
 *
 * Spec: lotlogic-backend docs/superpowers/specs/2026-11-30-boot-requests-design.md. Pick the
 * property, tap a car seen in the last 24 hours (or type a plate), add photos (each uploads at
 * once, with its own progress and error), a reason and notes, send; the sent list shows what the
 * office decided.
 *
 * Self-contained, like agent.spec.ts: builds and serves THIS branch's frontend, starts signed in,
 * fakes the boot-portal (boots and properties only) and the backend's /boot-approvals routes.
 * Nothing reaches a real backend. Phone screenshots (390 px) land in
 * tests/test-results/boot-requests-sender/.
 */
import path from 'node:path';
import fs from 'node:fs';
import { test, expect, type Page, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';
import { setTheme } from '../fixtures/dashboardWorld';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const SHOTS = path.resolve(__dirname, '../test-results/boot-requests-sender');
const PORTAL = 'https://nzdkoouoaedbbccraoti.supabase.co/functions/v1/boot-portal';
const API = 'https://lotlogic-backend-production.up.railway.app';
const PHONE = { width: 390, height: 844 };
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'm1' })}.sig`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); fs.mkdirSync(SHOTS, { recursive: true }); });
test.afterAll(async () => { await server.close(); });
test.use({ viewport: PHONE });

const iso = (minFromNow: number) => new Date(Date.now() + minFromNow * 60000).toISOString();
const shot = (page: Page, name: string, fullPage = true) => page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage });

type Req = Record<string, any>;

/** A fake of the backend's /boot-approvals routes, plus the two boot-portal reads the tab makes. */
function world() {
  const w = {
    properties: [{ id: 'p1', name: 'Mayfield Memorial Apartments', address: '4912 Daybreak Dr' }] as Array<Record<string, string>>,
    candidates: [
      { plate: 'PNX4821', normalized_plate: 'PNX4821', session_id: 's1', first_seen_at: iso(-130), last_seen_at: iso(-4),
        camera_photo_url: 'https://pub.test/cam/pnx.png', status: 'no_pass', pass_valid_until: null, open_request: null },
      { plate: 'KMD 4821', normalized_plate: 'KMD4821', session_id: 's2', first_seen_at: iso(-300), last_seen_at: iso(-60),
        camera_photo_url: 'https://pub.test/cam/kmd.png', status: 'pass_expired', pass_valid_until: iso(-90),
        open_request: { id: 'r-open', status: 'pending', expires_at: iso(100) } },
      { plate: 'TXL9034', normalized_plate: 'TXL9034', session_id: 's3', first_seen_at: iso(-20), last_seen_at: iso(-20),
        camera_photo_url: null, status: 'visitor_pass', pass_valid_until: iso(240), open_request: null },
    ] as Req[],
    requests: [
      { id: 'r-open', property_id: 'p1', property_name: 'Mayfield Memorial Apartments', plate: 'KMD 4821', reason: 'expired_pass',
        reason_label: 'Parking pass expired', notes: 'Back row by the bin', status: 'pending', requested_at: iso(-20), expires_at: iso(100),
        decided_at: null, decided_via: null, decided_by: null, decision_note: null, requested_by_name: 'Dana Reyes', photo_count: 2,
        has_camera_photo: true, last_seen_at: iso(-60), can_decide: false, email_status: 'sent' },
      { id: 'r-ok', property_id: 'p1', plate: 'MWE6012', reason: 'fire_lane', reason_label: 'Fire lane', notes: null, status: 'approved',
        requested_at: iso(-200), expires_at: iso(-20), decided_at: iso(-150), decided_via: 'email', decided_by: 'Kurt Romondt',
        decision_note: 'Go ahead, it has been there all week', requested_by_name: 'Dana Reyes', photo_count: 1, has_camera_photo: false, email_status: 'sent' },
      { id: 'r-no', property_id: 'p1', plate: 'ABC1234', reason: 'other', reason_label: 'Other', notes: 'Parked across two spaces', status: 'denied',
        requested_at: iso(-400), expires_at: iso(-220), decided_at: iso(-380), decided_via: 'dashboard', decided_by: 'Kurt Romondt',
        decision_note: null, requested_by_name: 'Gabe', photo_count: 1, has_camera_photo: true, email_status: 'sent' },
      { id: 'r-exp', property_id: 'p1', plate: 'QRS5555', reason: 'no_pass', reason_label: 'No parking pass', status: 'expired',
        requested_at: iso(-600), expires_at: iso(-420), photo_count: 1, has_camera_photo: false, requested_by_name: 'Dana Reyes', email_status: 'sent' },
      { id: 'r-gone', property_id: 'p1', plate: 'LMN2222', reason: 'no_pass', reason_label: 'No parking pass', status: 'cancelled',
        requested_at: iso(-700), expires_at: iso(-520), decided_at: iso(-650), photo_count: 1, has_camera_photo: false, requested_by_name: 'Dana Reyes', email_status: 'sent' },
    ] as Req[],
    noApprover: false,
    failFirstUpload: false,
    uploads: 0,
    posts: [] as Req[],
    listCalls: 0,
  };

  const json = (r: Route, body: unknown, status = 200) =>
    r.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });

  async function api(r: Route) {
    const req = r.request();
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS });
    const u = new URL(req.url());
    const p = u.pathname;
    if (p === '/auth/me') {
      return json(r, { type: 'partner', id: 'll', email: 'dana@example.com', company_name: 'LotLogic', display_name: 'LotLogic', lots: [], properties: [],
        member: { id: 'm1', name: 'Dana Reyes', role: 'driver', properties: [], admin_names: [] } });
    }
    if (p === '/boot-approvals/candidates') {
      expect(u.searchParams.get('hours')).toBe('24');
      return json(r, { candidates: u.searchParams.get('property_id') === 'p1' ? w.candidates : [] });
    }
    if (p === '/boot-approvals/uploads') {
      w.uploads += 1;
      expect(req.headers()['content-type']).toContain('multipart/form-data');
      expect(req.headers()['authorization']).toBe(`Bearer ${JWT}`);
      if (w.failFirstUpload && w.uploads === 1) return json(r, { detail: 'too_large' }, 413);
      return json(r, { photo_key: `pk-${w.uploads}` });
    }
    if (p === '/boot-approvals' && req.method() === 'POST') {
      const body = req.postDataJSON();
      w.posts.push(body);
      if (w.noApprover) return json(r, { detail: 'no_approver' }, 409);
      const norm = String(body.plate).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const open = w.requests.find(x => String(x.plate).toUpperCase().replace(/[^A-Z0-9]/g, '') === norm && ['pending', 'approved'].includes(x.status));
      if (open) return json(r, { detail: 'open_request_exists', request_id: open.id }, 409);
      const made = { id: `r-new-${w.posts.length}`, property_id: body.property_id, property_name: 'Mayfield Memorial Apartments', plate: body.plate,
        reason: body.reason, reason_label: body.reason === 'other' ? 'Other' : 'No parking pass', notes: body.notes ?? null, status: 'pending',
        requested_at: new Date().toISOString(), expires_at: iso(180), decided_at: null, decided_via: null, decided_by: null, decision_note: null,
        requested_by_name: 'Dana Reyes', photo_count: body.photo_keys.length, has_camera_photo: true, last_seen_at: iso(-4), can_decide: false, email_status: 'sending' };
      w.requests.unshift(made);
      const c = w.candidates.find(x => x.normalized_plate === norm);
      if (c) c.open_request = { id: made.id, status: 'pending', expires_at: made.expires_at };
      return json(r, { request: made }, 201);
    }
    if (p === '/boot-approvals' && req.method() === 'GET') {
      w.listCalls += 1;
      return json(r, { requests: u.searchParams.get('property_id') === 'p1' ? w.requests : [] });
    }
    if (/^\/boot-approvals\/[^/]+\/photos\/[^/]+$/.test(p)) {
      return r.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: PNG });
    }
    return json(r, u.pathname.includes('/rest/') ? [] : {});
  }

  async function install(page: Page, as: 'agent' | 'admin') {
    const session = as === 'agent'
      ? { _token: JWT, _role: 'partner', id: 'll', email: 'dana@example.com', member_id: 'm1', member_role: 'driver', member_name: 'Dana Reyes', company_name: 'LotLogic', business_name: 'LotLogic', _ts: Date.now() }
      : { _token: JWT, _role: 'owner', id: 'o1', email: 'gabriel@lotlogicparking.com', name: 'Gabe', is_platform_admin: true, is_admin: true, email_verified: true, _ts: Date.now() };
    await page.addInitScript(([s, tab]) => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem('lotlogic_session', s); localStorage.setItem('lotlogic_tab', tab); localStorage.setItem('lotlogic_enf_tab', 'requests'); sessionStorage.setItem('seeded', '1');
      }
    }, [JSON.stringify(session), as === 'agent' ? 'lots' : 'enforcement']);
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await page.route((u) => u.href.startsWith(API) || /supabase\.co\/(rest|auth)\//.test(u.href), api);
    await page.route('https://pub.test/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: PNG }));
    await page.route(`${PORTAL}/**`, async (r: Route) => {
      const req = r.request();
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS });
      const route = new URL(req.url()).pathname.split('/').pop();
      const me = as === 'agent'
        ? { member_id: 'm1', partner_id: 'll', role: 'driver', name: 'Dana Reyes', email: 'dana@example.com', company: 'LotLogic' }
        : { member_id: null, partner_id: null, role: 'admin', name: 'Gabe', email: 'gabriel@lotlogicparking.com', company: 'LotLogic', lotlogic: true };
      const body = route === 'boots' ? { ok: true, me, boots: [] }
        : route === 'properties' ? { ok: true, properties: w.properties }
          : route === 'agents' ? { ok: true, agents: [], properties: w.properties }
            : route === 'payments' ? { ok: true, rows: [], square_ok: true, since: '2026-11-15T05:00:00Z' }
              : { ok: false, error: 'not_found', message: 'Not found' };
      return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
    });
    await page.goto(`${server.origin}/app`);
    await expect(page.getByTestId('enforcement-page')).toBeVisible({ timeout: 30_000 });
  }
  return { w, install };
}

const section = (page: Page) => page.getByTestId('boot-requests');
const car = (page: Page, plate: string) => section(page).getByTestId('br-candidate').filter({ hasText: plate });
const sheet = (page: Page) => page.getByRole('dialog');
const png = (name: string) => ({ name, mimeType: 'image/png', buffer: PNG });

test.describe('Boot requests: the sending side @desktop-only', () => {
  test('an agent sees the cars at their one property, with status and open-request chips, and plate search', async ({ page }) => {
    const { install } = world(); await install(page, 'agent');
    const s = section(page);
    await expect(s).toContainText('Mayfield Memorial Apartments');
    await expect(s.getByLabel('Property')).toHaveCount(0); // one property: no picker
    await expect(s.getByTestId('br-candidate')).toHaveCount(3);
    await expect(car(page, 'PNX4821')).toContainText('No parking pass');
    await expect(car(page, 'PNX4821')).toContainText(/First seen .* · last seen /);
    await expect(car(page, 'KMD 4821')).toContainText('Parking pass expired');
    await expect(car(page, 'KMD 4821')).toContainText('Request waiting for the office');
    await expect(car(page, 'TXL9034')).toContainText('Parking pass until');
    await expect(s.getByTestId('br-sent')).toHaveCount(5);
    await s.scrollIntoViewIfNeeded();
    await shot(page, '01-cars');

    await s.getByPlaceholder('Search plates').fill('4821');
    await expect(s.getByTestId('br-candidate')).toHaveCount(2);
    await s.getByPlaceholder('Search plates').fill('zzz99');
    await expect(s.getByTestId('br-candidate')).toHaveCount(0);
    await expect(s).toContainText('No car matching ZZZ99 was seen.');
    await s.getByRole('button', { name: 'Send a request for ZZZ99' }).click();
    await expect(sheet(page).getByLabel('Plate')).toHaveValue('ZZZ99');
    await sheet(page).getByRole('button', { name: 'Not now' }).click();
    await expect(sheet(page)).toHaveCount(0);

    // the copy rule: no pass-type words, no money
    const text = await s.innerText();
    expect(text).not.toMatch(/\b(resident|visitor|guest|temporary|permanent|driver)s?\b/i);
    expect(text).not.toMatch(/\$|\bfee\b/i);
  });

  test('the car photo opens the full-screen viewer', async ({ page }) => {
    const { install } = world(); await install(page, 'agent');
    await car(page, 'PNX4821').getByRole('button', { name: 'Open the camera photo of PNX4821 full screen' }).click();
    const v = page.getByTestId('photo-viewer');
    await expect(v).toBeVisible();
    await expect(v).toContainText('PNX4821');
    await expect(page.getByTestId('photo-viewer-count')).toContainText('1 of 2'); // TXL9034 has no photo
    await shot(page, '02-viewer');
    await page.keyboard.press('Escape');
    await expect(v).toHaveCount(0);
  });

  test('send: photos upload one by one (a failure retries), Other needs a note, the request lands in the sent list', async ({ page }) => {
    const { w, install } = world(); w.failFirstUpload = true; await install(page, 'agent');
    await car(page, 'PNX4821').getByRole('button', { name: /Send a boot request/ }).click();
    const d = sheet(page);
    await expect(d).toContainText('Boot request · PNX4821');
    await expect(d.getByLabel('Reason')).toHaveValue('no_pass'); // the camera's status, preselected
    await expect(d.getByTestId('br-missing')).toHaveText('Still needed: a photo.');
    await expect(d.getByRole('button', { name: 'Send to the office' })).toBeDisabled();
    // the camera input is the phone's camera, several at once
    await expect(d.getByTestId('br-camera')).toHaveAttribute('capture', 'environment');
    await expect(d.getByTestId('br-camera')).toHaveAttribute('accept', 'image/*');
    await expect(d.getByTestId('br-camera')).toHaveAttribute('multiple', '');

    await d.getByTestId('br-library').setInputFiles([png('a.png'), png('b.png')]);
    await expect(d.getByTestId('br-shot')).toHaveCount(2);
    await expect(d.getByTestId('br-shot').filter({ hasText: 'This photo is too big (10 MB at most). Take it again.' })).toHaveCount(1);
    await expect(d.getByTestId('br-shot').filter({ hasText: 'Uploaded' })).toHaveCount(1);
    await expect(d.getByTestId('br-missing')).toHaveText("Retry or remove the photos that didn't upload.");
    await shot(page, '03-sheet-upload-error');
    await d.getByRole('button', { name: 'Retry' }).click();
    await expect(d.getByTestId('br-shot').filter({ hasText: 'Uploaded' })).toHaveCount(2);
    // a third, then removed
    await d.getByTestId('br-camera').setInputFiles([png('c.png')]);
    await expect(d.getByTestId('br-shot').filter({ hasText: 'Uploaded' })).toHaveCount(3);
    await d.getByRole('button', { name: 'Remove photo 3' }).click();
    await expect(d.getByTestId('br-shot')).toHaveCount(2);
    await expect(d).toContainText('2 of 8 photos');

    await d.getByLabel('Reason').selectOption('other');
    await expect(d.getByTestId('br-missing')).toHaveText('Still needed: a note saying what is wrong.');
    await d.getByLabel(/Notes/).fill('Parked across the dumpster pad');
    await shot(page, '04-sheet-ready');
    await shot(page, '04b-sheet-ready-phone', false); // what the phone shows: the sheet over the page
    await d.getByRole('button', { name: 'Send to the office' }).click();
    await expect(d).toHaveCount(0);

    const body = w.posts.at(-1)!;
    // Two upload at once, so which of a.png / b.png got the 413 varies; the retry is pk-3, the removed photo pk-4.
    expect({ ...body, photo_keys: [...body.photo_keys].sort() }).toEqual({
      property_id: 'p1', plate: 'PNX4821', session_id: 's1', reason: 'other', notes: 'Parked across the dumpster pad', photo_keys: ['pk-2', 'pk-3'],
    });
    await expect(page.getByTestId('br-flash')).toContainText('Sent the request for PNX4821. The office has until');
    const first = section(page).getByTestId('br-sent').first();
    await expect(first).toContainText('PNX4821');
    await expect(first.getByTestId('br-sent-status')).toHaveText('Waiting for the office');
    await expect(car(page, 'PNX4821')).toContainText('Request waiting for the office');
    await shot(page, '05-sent');
  });

  test('a car with an open request shows that request instead of the form', async ({ page }) => {
    const { install } = world(); await install(page, 'agent');
    await car(page, 'KMD 4821').getByRole('button', { name: /See the request/ }).click();
    const d = sheet(page).getByTestId('br-exists');
    await expect(d).toContainText('A request for KMD 4821 is already open, so there is nothing more to send.');
    await expect(d.getByTestId('br-sent-status')).toHaveText('Waiting for the office');
    await expect(d).toContainText('Back row by the bin');
    await shot(page, '06-open-request');
  });

  test('a typed plate that already has an open request: the 409 shows it', async ({ page }) => {
    const { w, install } = world(); await install(page, 'agent');
    await section(page).getByTestId('br-type-plate').click();
    const d = sheet(page);
    await d.getByLabel('Plate').fill('kmd-4821');
    await expect(d).toContainText('Checked as KMD4821');
    await d.getByTestId('br-library').setInputFiles([png('a.png')]);
    await expect(d.getByTestId('br-shot').filter({ hasText: 'Uploaded' })).toHaveCount(1);
    await d.getByLabel('Reason').selectOption('expired_pass');
    await d.getByRole('button', { name: 'Send to the office' }).click();
    await expect(d.getByTestId('br-exists')).toContainText('already open');
    await expect(d.getByTestId('br-exists').getByTestId('br-sent-status')).toHaveText('Waiting for the office');
    expect(w.posts.at(-1)).toMatchObject({ plate: 'KMD-4821', reason: 'expired_pass', photo_keys: ['pk-1'] });
    expect(w.posts.at(-1)!.session_id).toBeUndefined();
  });

  test('a typed plate keeps its own work: another plate starts empty, the same plate gets its work back', async ({ page }) => {
    const { install } = world(); await install(page, 'agent');
    await section(page).getByTestId('br-type-plate').click();
    let d = sheet(page);
    await d.getByLabel('Plate').fill('ABC1234');
    await d.getByTestId('br-library').setInputFiles([png('a.png'), png('b.png'), png('c.png')]);
    await expect(d.getByTestId('br-shot').filter({ hasText: 'Uploaded' })).toHaveCount(3);
    await d.getByLabel('Reason').selectOption('fire_lane');
    await d.getByLabel(/Notes/).fill('Across the fire lane by building B');
    await d.getByRole('button', { name: 'Not now' }).click();
    await expect(sheet(page)).toHaveCount(0);

    // another car, from the search: none of ABC1234's photos, reason or notes come with it
    await section(page).getByPlaceholder('Search plates').fill('xyz9876');
    await section(page).getByRole('button', { name: 'Send a request for XYZ9876' }).click();
    d = sheet(page);
    await expect(d).toContainText('Boot request · XYZ9876');
    await expect(d.getByLabel('Plate')).toHaveValue('XYZ9876');
    await expect(d.getByTestId('br-shot')).toHaveCount(0);
    await expect(d.getByLabel('Reason')).toHaveValue('');
    await expect(d.getByLabel(/Notes/)).toHaveValue('');
    await expect(d.getByRole('button', { name: 'Send to the office' })).toBeDisabled();
    await d.getByLabel('Reason').selectOption('blocking');
    await d.getByRole('button', { name: 'Not now' }).click();

    // the same plate again, written another way, keeps what was entered for it
    await section(page).getByPlaceholder('Search plates').fill('xyz-9876');
    await section(page).getByRole('button', { name: 'Send a request for XYZ9876' }).click();
    await expect(sheet(page).getByLabel('Plate')).toHaveValue('XYZ9876');
    await expect(sheet(page).getByLabel('Reason')).toHaveValue('blocking');
  });

  test('no approver at the property: said in the sheet, the photos stay', async ({ page }) => {
    const { w, install } = world(); w.noApprover = true; await install(page, 'agent');
    await car(page, 'TXL9034').getByRole('button', { name: /Send a boot request/ }).click();
    const d = sheet(page);
    await d.getByTestId('br-library').setInputFiles([png('a.png')]);
    await expect(d.getByTestId('br-shot').filter({ hasText: 'Uploaded' })).toHaveCount(1);
    await d.getByLabel('Reason').selectOption('fire_lane');
    await d.getByRole('button', { name: 'Send to the office' }).click();
    await expect(d.getByTestId('br-error')).toHaveText('No one is set up to approve boots at this property yet.');
    await expect(d.getByTestId('br-shot')).toHaveCount(1);
    await shot(page, '07-no-approver');
    // closing keeps the work: reopening the car brings it back
    await d.getByRole('button', { name: 'Not now' }).click();
    await car(page, 'TXL9034').getByRole('button', { name: /Send a boot request/ }).click();
    await expect(sheet(page).getByTestId('br-shot')).toHaveCount(1);
    await expect(sheet(page).getByLabel('Reason')).toHaveValue('fire_lane');
  });

  test('network failure on send: said, nothing lost', async ({ page }) => {
    const { install } = world(); await install(page, 'agent');
    await car(page, 'PNX4821').getByRole('button', { name: /Send a boot request/ }).click();
    const d = sheet(page);
    await d.getByTestId('br-library').setInputFiles([png('a.png')]);
    await expect(d.getByTestId('br-shot').filter({ hasText: 'Uploaded' })).toHaveCount(1);
    await page.route((u) => u.href === `${API}/boot-approvals`, (r) => (r.request().method() === 'POST' ? r.abort('internetdisconnected') : r.fallback()));
    await d.getByRole('button', { name: 'Send to the office' }).click();
    await expect(d.getByTestId('br-error')).toContainText("Couldn't reach LotLogic. Check your connection and try again. Your photos are kept.");
    await expect(d.getByTestId('br-shot')).toHaveCount(1);
    await expect(d.getByRole('button', { name: 'Send to the office' })).toBeEnabled();
  });

  test('the sent list: each status, who decided and how, the office\'s note, photos in the viewer', async ({ page }) => {
    const { install } = world(); await install(page, 'agent');
    const sent = section(page).getByTestId('br-sent');
    const row = (plate: string) => sent.filter({ hasText: plate });
    await expect(row('MWE6012').getByTestId('br-sent-status')).toHaveText('Approved: go ahead');
    await expect(row('MWE6012')).toContainText(/Approved .* by Kurt Romondt, by email\./);
    await expect(row('MWE6012')).toContainText('Note from the office: Go ahead, it has been there all week');
    await expect(row('ABC1234').getByTestId('br-sent-status')).toHaveText('Denied: do not boot');
    await expect(row('ABC1234')).toContainText('on the dashboard');
    await expect(row('QRS5555').getByTestId('br-sent-status')).toHaveText('Expired');
    await expect(row('QRS5555')).toContainText('The office did not answer by');
    await expect(row('LMN2222').getByTestId('br-sent-status')).toHaveText('No longer needed');
    await expect(row('KMD 4821')).toContainText(/Sent .* by Dana Reyes/);
    await row('KMD 4821').getByRole('button', { name: 'Open the 3 photos of KMD 4821 full screen' }).click();
    await expect(page.getByTestId('photo-viewer-count')).toContainText('1 of 3');
    await page.keyboard.press('Escape');
    await row('MWE6012').scrollIntoViewIfNeeded();
    await shot(page, '08-sent-list');
  });

  test('the sent list reads again every 30 s', async ({ page }) => {
    const { w, install } = world();
    await page.clock.install();
    await install(page, 'agent');
    await expect(section(page).getByTestId('br-sent')).toHaveCount(5);
    const before = w.listCalls;
    w.requests[0] = { ...w.requests[0], status: 'approved', decided_at: new Date().toISOString(), decided_via: 'email', decided_by: 'Kurt Romondt' };
    await page.clock.runFor(31_000);
    await expect.poll(() => w.listCalls).toBeGreaterThan(before);
    await expect(section(page).getByTestId('br-sent').filter({ hasText: 'KMD 4821' }).getByTestId('br-sent-status')).toHaveText('Approved: go ahead');
  });

  test('a driver sees only his lots: properties he is not assigned to are not offered', async ({ page }) => {
    const { w, install } = world();
    w.properties = [{ id: 'p1', name: 'Mayfield Memorial Apartments', assigned: true }, { id: 'p2', name: 'Spring Lake', assigned: false }] as any;
    await install(page, 'agent');
    const s = section(page);
    await expect(s).toContainText('Mayfield Memorial Apartments');
    await expect(s.getByLabel('Property')).toHaveCount(0); // his one lot: no picker, Spring Lake never offered
    await expect(s).not.toContainText('Spring Lake');
    await expect(s.getByTestId('br-candidate')).toHaveCount(3);
  });

  test('an admin with several properties picks one first', async ({ page }) => {
    const { w, install } = world();
    w.properties = [{ id: 'p1', name: 'Mayfield Memorial Apartments' }, { id: 'p2', name: 'Spring Lake' }];
    await install(page, 'admin');
    const s = section(page);
    await expect(s).toContainText('Pick a property to see the cars seen there.');
    await expect(s.getByTestId('br-candidate')).toHaveCount(0);
    await s.getByLabel('Property').selectOption('p2');
    await expect(s.getByTestId('br-no-cars')).toBeVisible();
    await expect(s.getByTestId('br-no-sent')).toBeVisible();
    await s.getByLabel('Property').selectOption('p1');
    await expect(s.getByTestId('br-candidate')).toHaveCount(3);
    await shot(page, '09-admin-picker');
  });

  test('no serious accessibility problems on the section and the sheet, in both themes', async ({ page }) => {
    const { install } = world(); await install(page, 'agent');
    await expect(section(page).getByTestId('br-sent')).toHaveCount(5);
    const scan = async (label: string, include: string) => {
      const { violations } = await new AxeBuilder({ page }).include(include)
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }));
      expect(blocking, label).toEqual([]);
    };
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await scan(`section · ${theme}`, '[data-testid="boot-requests"]');
      await car(page, 'PNX4821').getByRole('button', { name: /Send a boot request/ }).click();
      if (theme === 'light') {
        await sheet(page).getByTestId('br-library').setInputFiles([png('a.png')]);
        await expect(sheet(page).getByTestId('br-shot').filter({ hasText: 'Uploaded' })).toHaveCount(1);
      }
      await scan(`sheet · ${theme}`, '[role="dialog"]');
      await sheet(page).getByRole('button', { name: 'Not now' }).click();
    }
  });
});

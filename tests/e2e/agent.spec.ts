/**
 * The Enforcement tab for a LotLogic boot agent (frontend/src/pages/EnforcementPage.jsx).
 *
 * Gabe, 2026-11-16: "merge the lotlogic agent into the enforcement tab" and "we want them to be
 * able to view the properties that they are scoped into". An agent signs in to /app with their
 * LotLogic login; their nav is Enforcement and Account, the tab lists the boots on cars (their
 * company's placements) and the properties they cover, and booting a car is Victor's four steps
 * from the old /agent screen (which now redirects to /app).
 *
 * LotLogic fields keyed boots only: ordinary numbered boots and their keys, no electronics
 * (docs/keyed-boots.md), and not registered (owner, 2026-12-14: "They are not an assignable item;
 * the enforcement officer just needs an evidence trail"). The record is the placement, keyed by its
 * id; the agent may note the number painted on the boot. Every boot carries the same pay QR.
 * Nothing is ever sent to a boot: boot-portal records what the agent did.
 *
 * Self-contained: builds and serves THIS branch's frontend, starts signed in (a stored dashboard
 * session), answers the backend's /auth/me, and answers every boot-portal call from a small fake
 * of the deployed function (supabase/functions/boot-portal/index.ts): no backend, no boots.
 *
 * Phone screenshots (390 px) land in tests/test-results/agent-screens/.
 */
import path from 'node:path';
import fs from 'node:fs';
import { test, expect, type Page, type Route } from '@playwright/test';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const SHOTS = path.resolve(__dirname, '../test-results/agent-screens');
const PORTAL = 'https://nzdkoouoaedbbccraoti.supabase.co/functions/v1/boot-portal';
const API = 'https://lotlogic-backend-production.up.railway.app';
const PHONE = { width: 390, height: 844 };
// A dashboard session token has the shape of a JWT; nothing here checks its signature.
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'm1' })}.sig`;

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); fs.mkdirSync(SHOTS, { recursive: true }); });
test.afterAll(async () => { await server.close(); });
test.use({ viewport: PHONE });

const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const IMG = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"><rect width="4" height="3" fill="#555"/></svg>');
const ME = { member_id: 'm1', partner_id: 'll', role: 'dispatcher', name: 'Dana Reyes', email: 'dana@example.com', company: 'LotLogic' };
const ADMIN_ME = { member_id: null, partner_id: null, role: 'admin', name: 'Gabe', email: 'gabriel@lotlogicparking.com', company: 'LotLogic', lotlogic: true };
const REASONS = { police_fire_ems: 'Police, fire or EMS ordered the car moved', medical: 'Medical emergency', other: 'Other' };
const MAYFIELD = 'Mayfield Memorial Apartments';
const OPEN = ['locking', 'active', 'release_authorized'];

/** One placement as GET /placement answers it (a boot_deployments row and its evidence). */
type Placement = Record<string, any>;

/** A fake of the deployed boot-portal, one per test. Keyed boots are not registered: the placements are the record. */
function world() {
  const placements: Placement[] = [
    { id: 'd2', status: 'active', plate_text: 'KMD4821', plate_state: 'NC', boot_number: '2', property_id: 'p1', property: MAYFIELD, vehicle: 'Black Nissan Altima',
      fee_cents: 25000, applied_at: iso(9000e3), lock_confirmed_at: iso(9000e3), applied_by_name: 'Dana Reyes', driver_signed_name: 'Dana Reyes', driver_signed_at: iso(9000e3),
      driver_attestation: 'I, Dana Reyes, placed boot No. 2 on the vehicle with plate KMD4821 (NC) on 11/16/2026, 10:04:05 AM. The plate, photo and location I submitted are accurate.',
      photo_url: IMG, signature_url: IMG, notes: 'Location: Building C, row 2', gps: null, geo: null, tow_company: 'N Style Towing LLC', tow_company_phone: '+17045550100' },
    { id: 'd3', status: 'release_authorized', release_reason: 'paid', plate_text: 'MWE6012', plate_state: 'NC', boot_number: null, property_id: 'p1', property: MAYFIELD, fee_cents: 25000,
      paid_at: iso(1200e3), paid_amount_cents: 25000, released_at: iso(1200e3), applied_at: iso(90000e3), applied_by_name: 'Dana Reyes', driver_signed_name: 'Dana Reyes',
      photo_url: IMG, signature_url: IMG, motorist_release_name: 'Ana Ortiz', motorist_release_at: iso(1300e3), motorist_release_via: 'pay_page',
      motorist_signature_url: IMG, motorist_release_text: 'I, Ana Ortiz, agree to pay $250.00 by card to have the boot removed from the vehicle with plate MW***12. (Release draft-2026-12-14.2)' },
    { id: 'd4', status: 'release_authorized', release_reason: 'waived', plate_text: 'TXL9034', plate_state: 'NC', boot_number: '4', property_id: 'p1', property: MAYFIELD, fee_cents: 25000,
      released_at: iso(600e3), applied_at: iso(7200e3), applied_by_name: 'Eli Turner', driver_signed_name: 'Eli Turner', notes: 'waived: Office asked' },
    { id: 'd5', status: 'unlocked', release_reason: 'cash', plate_text: 'ZRT5512', plate_state: 'NC', boot_number: null, property_id: 'p1', property: MAYFIELD, fee_cents: 25000,
      paid_at: iso(5400e3), paid_amount_cents: 25000, released_at: iso(5400e3), unlocked_at: iso(3600e3), applied_at: iso(20000e3), applied_by_name: 'Dana Reyes', cash_received_by: 'Dana Reyes' },
  ];
  const w = {
    placements, calls: [] as Array<{ route: string; body: any }>, admin: false, bootman: false, smsFails: false,
    read: null as null | Record<string, unknown>,   // what read-plate reads off the plate photo; null: nothing
    scans: [] as Array<Record<string, unknown>>,     // what scan-plate answers, a frame at a time; empty: nothing read
    properties: [{ id: 'p1', name: MAYFIELD, address: '4912 Daybreak Dr, Charlotte, NC 28269' }] as Array<Record<string, string>>,
  };
  const byId = (id: string) => placements.find((p) => p.id === id);
  const isOpen = (p: Placement) => OPEN.includes(p.status);
  // GET /placements: per placement only these fields, newest first.
  const LIST = ['id', 'status', 'plate_text', 'plate_state', 'boot_number', 'property_id', 'property', 'vehicle', 'applied_at', 'applied_by_name',
    'fee_cents', 'paid_at', 'release_reason', 'released_at', 'unlocked_at'];
  const row = (p: Placement) => Object.fromEntries(LIST.map((k) => [k, p[k] ?? null]));
  const ok = (data: object) => ({ status: 200, body: { ok: true, ...data } });
  const no = (status: number, error: string, message: string) => ({ status, body: { ok: false, error, message } });
  const now = () => new Date().toISOString();

  function answer(route: string, body: any, q: URLSearchParams): { status: number; body: object } {
    w.calls.push({ route, body });
    const me = w.admin ? ADMIN_ME : w.bootman ? { ...ME, role: 'driver' } : ME;
    if (route === 'placements') {
      return ok({ me, placements: placements.slice().sort((a, b) => b.applied_at.localeCompare(a.applied_at)).map(row) });
    }
    if (route === 'properties') return ok({ properties: w.properties });
    if (route === 'strip-malls') return ok({ properties: w.properties.filter((p: any) => p.assigned !== false) });
    if (route === 'camera-pass') return no(503, 'cameras_not_set_up', "The cameras aren't connected yet.");
    if (route === 'agents') return w.admin ? ok({ agents: [], properties: w.properties }) : no(403, 'not_allowed', 'Managing agents is for LotLogic admins.');
    if (route === 'payments') return w.admin ? ok({ rows: [], square_ok: true, since: '2026-11-15T05:00:00Z' }) : no(403, 'not_allowed', 'The payments log is for LotLogic admins.');
    if (route === 'placement') {
      const p = byId(String(q.get('id')));
      return p ? ok({ me, placement: p, emergency_reasons: REASONS }) : no(404, 'unknown_placement', 'That placement is not in your company.');
    }
    if (route === 'photo-url') {
      // boot-portal UPLOAD_KIND: the kind asked for -> the stored file's prefix. A new placement's files have no placement yet.
      const prefix = ({ plate: 'plate', lock: 'lock', signature: 'sig', motorist: 'msig', emergency: 'emergency' } as Record<string, string>)[body.kind] ?? 'lock';
      const ext = prefix === 'sig' || prefix === 'msig' ? 'png' : 'jpg';
      const dir = body.deployment_id ?? 'new';
      return ok({ upload_url: `https://storage.test/put/${dir}/${body.kind}`, photo_path: `boot-photos/ll/${dir}/${prefix}-1.${ext}` });
    }
    if (route === 'scan-plate') {
      return ok(w.scans.shift() ?? { read: { plate: null, state: null, score: null, make: null, model: null, color: null }, box: null });
    }
    if (route === 'read-plate') {
      return ok({ read: w.read ?? { plate: null, state: null, score: null, make: null, model: null, color: null } });
    }
    if (route === 'lock') {
      if (placements.some((p) => isOpen(p) && p.plate_text === body.plate_text)) {
        return no(409, 'already_booted', `${body.plate_text} already has a boot on it.`);
      }
      const p: Placement = {
        id: `d${placements.length + 2}`, status: 'active', plate_text: body.plate_text, plate_state: body.plate_state, boot_number: body.boot_number ?? null,
        property_id: body.property_id, property: MAYFIELD, fee_cents: 25000, applied_at: now(), lock_confirmed_at: now(), applied_by_name: body.signed_name,
        driver_signed_name: body.signed_name, driver_signed_at: now(), photo_url: IMG, signature_url: IMG, notes: body.notes, gps: null, geo: null,
      };
      placements.push(p);
      return ok({ deployment_id: p.id, attestation: 'x', message: 'Signed. The boot is on the car.' });
    }
    const p = byId(String(body?.deployment_id));
    if (!p) return no(404, 'unknown_placement', 'That placement is not in your company.');
    if (route === 'cash') {
      if (p.status !== 'active') return no(409, 'not_on_car', 'That boot is not on a car.');
      Object.assign(p, { status: 'release_authorized', release_reason: 'cash', paid_at: now(), paid_amount_cents: body.amount_cents, released_at: now(),
        cash_received_by: ME.name, motorist_release_name: body.motorist_name, motorist_release_at: now(), motorist_release_via: 'agent',
        motorist_signature_url: IMG, motorist_release_text: `I, ${body.motorist_name}, paid $250.00 in cash to Dana Reyes of LotLogic (Release draft-2026-12-14.2)` });
      return ok({ release_text: 'x', message: 'Cash recorded and released. Take the boot off with its key, then mark it removed.' });
    }
    if (route === 'removed') {
      if (!isOpen(p)) return no(409, 'not_on_car', 'That boot is not on a car.');
      if (p.status !== 'release_authorized') return no(402, 'not_released', `The boot on ${p.plate_text} hasn't been paid.`);
      if (!body.removed_at || typeof body.collected_cents !== 'number') return no(400, 'note_required', 'Missing the removal note.');
      if (p.tow ? typeof body.towed !== 'boolean' : typeof body.tow_dispatched !== 'boolean') return no(400, 'note_required', 'Missing the removal note.');
      Object.assign(p, { status: 'unlocked', unlocked_at: now() });
      if (p.tow && body.towed === false) return ok({ message: `Marked removed. Tow cancellation texted to ${p.tow.company}.` });
      return ok({ message: 'Marked removed.' });
    }
    if (route === 'unlock') {
      if (!w.admin) return no(403, 'dispatch_only', 'Only dispatch or an admin can waive the fee.');
      Object.assign(p, { status: 'release_authorized', release_reason: 'waived', released_at: now() });
      return ok({ message: 'Released. Take the boot off with its key, then mark it removed.' });
    }
    if (route === 'tow') {
      if (!isOpen(p) || p.status !== 'active') return no(409, 'not_on_car', 'That boot is not on a car.');
      if (p.tow) return no(409, 'already_dispatched', 'A tow was already dispatched for this boot.');
      if (w.smsFails) return no(502, 'sms_failed', "The text to N Style Towing LLC didn't send. Call them at +17045550100.");
      if (p.tow_by_text === false) {
        if (body.called !== true) return no(409, 'call_instead', "Texts to the tow company aren't working. Call N Style Towing LLC at (704) 555-0100, then tap I called them.");
        p.tow = { at: now(), by: ME.name, company: 'N Style Towing LLC', via: 'call' };
        return ok({ message: 'Logged: you called N Style Towing LLC for the tow.' });
      }
      p.tow = { at: now(), by: ME.name, company: 'N Style Towing LLC' };
      return ok({ message: 'Tow request texted to N Style Towing LLC.' });
    }
    if (route === 'emergency') {
      if (!isOpen(p)) return no(409, 'not_on_car', 'That boot is not on a car.');
      Object.assign(p, { status: 'release_authorized', release_reason: 'emergency', released_at: now(), emergency_unlocked_at: now(),
        emergency_reason: body.reason, emergency_reason_label: (REASONS as Record<string, string>)[body.reason], emergency_explanation: body.explanation });
      return ok({ message: 'Emergency release recorded. Open the boot with its key, then mark it removed.' });
    }
    return no(404, 'not_found', 'Not found');
  }

  async function install(page: Page) {
    await page.route(`${PORTAL}/**`, async (r: Route) => {
      const req = r.request();
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      const url = new URL(req.url());
      const route = url.pathname.split('/').pop()!;
      const a = answer(route, req.postDataJSON?.() ?? null, url.searchParams);
      await r.fulfill({ status: a.status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(a.body) });
    });
    await page.route('https://storage.test/**', (r) => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: '{}' }));
  }
  return { w, install, byId };
}

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });

/** Signed in to /app: as LotLogic's agent Dana (a dispatcher; `bootman`: a driver), or as Gabe (an admin). */
async function signIn(page: Page, as: 'agent' | 'admin' | 'bootman' = 'agent') {
  const role = as === 'bootman' ? 'driver' : 'dispatcher';
  // The bootman is signed in exactly as /auth/login leaves a team member: no company name yet (it comes from
  // /auth/me, whose email is LotLogic's company email, which is empty in production).
  const session = as === 'bootman'
    ? { _token: JWT, _role: 'partner', id: 'll', email: 'dana@example.com', member_id: 'm1', member_role: role, display_name: 'Dana Reyes', _ts: Date.now() }
    : as !== 'admin'
    ? { _token: JWT, _role: 'partner', id: 'll', email: 'dana@example.com', member_id: 'm1', member_role: role, member_name: 'Dana Reyes', company_name: 'LotLogic', business_name: 'LotLogic', _ts: Date.now() }
    : { _token: JWT, _role: 'owner', id: 'o1', email: 'gabriel@lotlogicparking.com', name: 'Gabe', is_platform_admin: true, is_admin: true, email_verified: true, _ts: Date.now() };
  const authMe = as !== 'admin'
    ? { type: 'partner', id: 'll', email: as === 'bootman' ? null : 'dana@example.com', company_name: 'LotLogic', display_name: 'LotLogic', is_admin: false, is_platform_admin: false, lots: [], properties: [],
      member: { id: 'm1', name: 'Dana Reyes', role, properties: [], admin_names: [] } }
    : { type: 'owner', id: 'o1', email: 'gabriel@lotlogicparking.com', name: 'Gabe', is_admin: true, is_platform_admin: true, email_verified: true, lots: [], properties: [] };
  await page.addInitScript(([s, tab]) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('lotlogic_session', s); localStorage.setItem('lotlogic_tab', tab); sessionStorage.setItem('seeded', '1');
    }
  }, [JSON.stringify(session), as !== 'admin' ? 'lots' : 'enforcement']);
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  // Nothing here talks to a real backend or a real Supabase; boot-portal is the fake above (routed after, so it wins).
  await page.route((u) => u.href.startsWith(API) || /supabase\.co\/(rest|auth)\//.test(u.href), (r: Route) => {
    const u = new URL(r.request().url());
    if (u.href.startsWith(API) && u.pathname === '/auth/me') return r.fulfill(json(authMe));
    return r.fulfill(json(u.pathname.includes('/rest/') ? [] : {}));
  });
  await page.goto(`${server.origin}/app`);
  await expect(page.getByTestId('enforcement-page')).toBeVisible({ timeout: 30_000 });
}

const nav = (page: Page) => page.getByRole('tablist', { name: 'Main navigation' }).getByRole('tab');
const enfTabs = (page: Page) => page.getByRole('tablist', { name: 'Enforcement' }).locator('.pp-tab-long');
const enfTab = (page: Page, id: string) => page.getByTestId(`enf-tab-${id}`).click();
const row = (page: Page, plate: string) => page.getByTestId('placement-row').filter({ hasText: plate });
const jpg = { mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) };
async function openRow(page: Page, plate: string) {
  await row(page, plate).locator('.enf-boot-head').click();
  await expect(row(page, plate).getByTestId('placement-detail')).toBeVisible();
}
async function shot(page: Page, name: string) {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}
async function drawSignature(page: Page) {
  const pad = page.getByTestId('sig-pad');
  await pad.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 70);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 20 + i * 18, box.y + 70 + (i % 2 ? -25 : 20));
  await page.mouse.up();
}

test.describe('Enforcement tab for a LotLogic agent @desktop-only', () => {
  // Owner, 2026-12-27: Jeremiah (a driver) "needs to see the cameras from 3720 and 5015 and he needs to see his boots
  // two tabs for him, cameras and boots ... nothing else".
  test('a bootman (a driver) gets two tabs, Boots and Cameras: no Requests, Properties or Account; his lots on Cameras', async ({ page }) => {
    const { w, install } = world(); w.bootman = true;
    w.properties = [{ id: 'p1', name: 'Mayfield Memorial Apartments', assigned: true }, { id: 'p2', name: 'Spring Lake', assigned: false }] as any;
    await install(page);
    await signIn(page, 'bootman');
    await expect(nav(page)).toHaveText(['Cameras', 'Boots']);
    await expect(page.getByRole('tablist', { name: 'Enforcement' })).toHaveCount(0);
    await expect(page.getByTestId('enforcement-page').getByRole('heading', { name: 'Boots' })).toBeVisible();
    await expect(page.getByTestId('placement-row')).toHaveCount(4);
    await expect(page.getByTestId('boot-a-car')).toBeVisible();
    await expect(page.getByTestId('bootman-sign-out')).toBeVisible();
    await nav(page).filter({ hasText: 'Cameras' }).click();
    await expect(page.getByTestId('tow-cameras-page')).toContainText('Live camera feeds at your properties.');
    await expect(page.getByTestId('tow-cam-property')).toHaveText([/Mayfield Memorial Apartments/]);
    await shot(page, '28-bootman-cameras');
  });

  test('an agent lands on Enforcement: the boots on cars and today\'s removed ones, the properties they cover, nothing of the admins\'', async ({ page }) => {
    const { install } = world(); await install(page);
    await signIn(page);
    await expect(nav(page)).toHaveText(['Enforcement', 'Account']);
    await expect(page.getByTestId('placement-row')).toHaveCount(4);
    // released (to take off) first, then on a car, then taken off today; newest first in each
    await expect(page.getByTestId('placement-row').locator('.enf-boot-name')).toHaveText(['TXL9034 NC', 'MWE6012 NC', 'KMD4821 NC', 'ZRT5512 NC']);
    await expect(row(page, 'MWE6012')).toContainText('Released, take it off');
    await expect(row(page, 'KMD4821')).toContainText('On the car');
    await expect(row(page, 'KMD4821')).toContainText(`${MAYFIELD} · boot No. 2 · placed `);
    await expect(row(page, 'ZRT5512')).toContainText('Removed');
    await expect(row(page, 'ZRT5512')).toContainText('taken off 1 h ago');
    const tiles = page.getByLabel('Boots on cars');
    await expect(tiles.locator('dt')).toHaveText(['On cars', 'To take off']);
    await expect(tiles.locator('dd')).toHaveText(['3', '2']);
    await expect(page.getByTestId('boot-a-car')).toBeVisible();
    // no boot registry, and nothing about electronics
    for (const word of ['Add boot', 'Battery', 'battery', 'checked in', 'Online', 'Offline', 'Tamper', 'Fault', 'Locked', 'Signal']) {
      await expect(page.getByTestId('enforcement-page')).not.toContainText(word);
    }
    // the agent's tabs: Boots, Requests, Properties; no Payments or Setup
    await expect(enfTabs(page)).toHaveText(['Boots (3)', 'Requests', 'Properties']);
    await enfTab(page, 'properties');
    const props = page.getByTestId('enf-properties');
    await expect(props).toContainText('Where you can boot');
    await expect(props).toContainText("Every LotLogic property. You can't boot at one while its enforcement is paused.");
    await expect(props.getByTestId('enf-property')).toHaveCount(1);
    await expect(props).toContainText(MAYFIELD);
    await expect(props).toContainText('4912 Daybreak Dr, Charlotte, NC 28269');
    await expect(props.getByRole('link', { name: 'Directions' })).toHaveAttribute('href', /google\.com\/maps\/search\/.*4912%20Daybreak%20Dr/);
    await expect(page.getByTestId('enf-agents')).toHaveCount(0);
    await expect(page.getByTestId('enf-payments')).toHaveCount(0);
    await shot(page, '01-agent-boots');
    await props.scrollIntoViewIfNeeded();
    await shot(page, '02-agent-properties');
  });

  // Check a plate: scan it with the phone, and the backend says whether the car is registered at the property
  // (GET /boot-approvals/plate-check). A covered car never offers the boot; an uncovered one opens Boot a car with
  // the property, the photo and the read carried over.
  // This browser has no camera, so the live scanner gives way to a photo (the fallback on a phone that blocks it).
  test('check a plate with a photo (no live camera): a covered car is DO NOT BOOT, an uncovered one goes on to Boot a car', async ({ page }) => {
    const { w, install } = world(); await install(page); await signIn(page);
    const checks: string[] = [];
    const answers: Record<string, object> = {
      PNX4821: { verdict: 'resident', detail: { unit: '4B', plate: 'PNX4821', vehicle: 'white Honda Civic', pass_kind: 'long-term' } },
      HJK2207: { verdict: 'not_registered', detail: { plate: 'HJK2207' }, suggestions: [{ plate: 'HJK2287', status: 'active', active_now: true, unit: '2C', valid_until: null }] },
      HJK2287: { verdict: 'guest', detail: { unit: '2C', plate: 'HJK2287', vehicle: '', hours_left: 6 } },
    };
    await page.route((u) => u.href.startsWith(`${API}/boot-approvals/plate-check`), (r: Route) => {
      const q = new URL(r.request().url()).searchParams;
      checks.push(`${q.get('property_id')}:${q.get('plate')}`);
      const a = answers[String(q.get('plate'))] ?? { verdict: 'not_registered', detail: { plate: q.get('plate') } };
      return r.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ plate: q.get('plate'), property_id: 'p1', property_name: MAYFIELD, strip_mall: false, ...a }) });
    });
    await page.getByTestId('check-a-plate').click();
    const flow = page.getByTestId('plate-check');
    await expect(flow.getByLabel('Property')).toHaveValue('p1');               // the agent's only property
    await expect(flow.getByTestId('scan-camera-note')).toContainText(/Scan with a photo|scan with a photo/);
    await expect(flow.getByTestId('live-scanner')).toHaveCount(0);
    await expect(flow.getByTestId('check-scan')).toHaveAttribute('capture', 'environment');
    await expect(flow.getByTestId('check-run')).toBeDisabled();
    await shot(page, '33-check-a-plate');

    // a car with a parking pass
    w.read = { plate: 'PNX4821', state: 'NC', score: 0.93, make: 'Honda', model: 'Civic', color: 'White' };
    await flow.getByTestId('check-scan').setInputFiles({ name: 'plate.jpg', ...jpg });
    const verdict = flow.getByTestId('check-verdict');
    await expect(verdict).toHaveAttribute('data-verdict', 'resident');
    await expect(verdict).toContainText('DO NOT BOOT');
    await expect(verdict).toContainText('Parking pass · Unit 4B');
    await expect(verdict).toContainText('Car on the parking pass: white Honda Civic');
    await expect(flow.getByTestId('check-plate')).toHaveValue('PNX4821');
    await expect(flow.getByTestId('check-scan-note')).toContainText('Read from the photo: White Honda Civic.');
    await expect(flow.getByTestId('check-boot')).toHaveCount(0);
    await shot(page, '34-check-do-not-boot');

    // the next car: no parking pass, and a near miss on file is one tap away
    w.read = { plate: 'HJK2207', state: 'SC', score: 0.9, make: 'Kia', model: 'Soul', color: 'Blue' };
    await flow.getByTestId('check-scan').setInputFiles({ name: 'plate.jpg', ...jpg });
    await expect(verdict).toHaveAttribute('data-verdict', 'not_registered');
    await expect(verdict).toContainText('NO PARKING PASS');
    await expect(verdict).toContainText(`No parking pass or hold at ${MAYFIELD}`);
    await expect(flow.getByTestId('check-suggestions')).toContainText('HJK2287 · Parking pass · Unit 2C');
    await shot(page, '35-check-no-parking-pass');
    await flow.getByRole('button', { name: 'Check plate HJK2287' }).click();
    await expect(verdict).toHaveAttribute('data-verdict', 'guest');
    await expect(flow.getByTestId('check-boot')).toHaveCount(0);

    // editing the plate clears the answer; checking the plate as read offers the boot
    await flow.getByTestId('check-plate').fill('hjk-2207');
    await expect(verdict).toHaveCount(0);
    await flow.getByTestId('check-run').click();
    await expect(verdict).toContainText('NO PARKING PASS');
    expect(checks).toEqual(['p1:PNX4821', 'p1:HJK2207', 'p1:HJK2287', 'p1:HJK2207']);
    await flow.getByTestId('check-boot').click();

    // Boot a car opens with the property, the plate photo and the read already in: only the boot photo is left
    const form = page.getByTestId('place-form');
    await expect(form.getByLabel('Property', { exact: true })).toHaveValue('p1');
    await expect(form.getByLabel('Plate', { exact: true })).toHaveValue('HJK2207');
    await expect(form.getByLabel('State')).toHaveValue('SC');
    await expect(form.getByTestId('place-plate-read')).toContainText('Read from the photo: Blue Kia Soul');
    await expect(form.getByTestId('place-missing')).toHaveText('Still needed: photo of the boot on the car');
    await shot(page, '36-check-to-boot-a-car');
  });

  test('no live property at all: the agent is told so', async ({ page }) => {
    const { w, install } = world(); w.properties = []; await install(page);
    await signIn(page);
    await enfTab(page, 'properties');
    await expect(page.getByTestId('enf-properties')).toContainText('No properties are live yet.');
  });

  test('a placement: each notice and the actions it offers', async ({ page }) => {
    const { install } = world(); await install(page); await signIn(page);
    const cases: Array<[string, string, string, string[], string]> = [
      ['KMD4821', 'Waiting for payment', '$250.00 fee. The motorist pays on their phone by scanning your pay QR (Show pay QR), or pays you: by card on Square (Charge card) or in cash (Take cash).',
        ['Show pay QR', 'Dispatch tow', 'Charge card', 'Take cash', 'Release without payment', 'Emergency release'], '03-placement-waiting-for-payment'],
      ['MWE6012', 'Paid $250.00 at', `Take the boot off with its key at ${MAYFIELD}, then mark it removed.`, ['Mark removed'], '04-placement-paid'],
      ['TXL9034', 'Fee waived', `Take the boot off with its key at ${MAYFIELD}, then mark it removed.`, ['Mark removed'], '05-placement-waived'],
      ['ZRT5512', '', '', [], '07-placement-taken-off'],
    ];
    for (const [plate, title, text, buttons, name] of cases) {
      await openRow(page, plate);
      const d = row(page, plate).getByTestId('placement-detail');
      if (title) {
        await expect(d.getByTestId('notice')).toHaveCount(1);
        await expect(d.getByTestId('notice')).toContainText(title);
        await expect(d.getByTestId('notice')).toContainText(text);
      } else {
        await expect(d.getByTestId('notice')).toHaveCount(0);
      }
      if (buttons.length) await expect(d.getByTestId('placement-actions').getByRole('button')).toHaveText(buttons);
      else await expect(d.getByTestId('placement-actions')).toHaveCount(0);
      await shot(page, name);
    }
    // the evidence trail: the one photo, the signature, the attestation and the boot number
    await openRow(page, 'KMD4821');
    const d = row(page, 'KMD4821').getByTestId('placement-detail');
    await expect(d.getByAltText('Boot on KMD4821')).toBeVisible();
    await expect(d.getByAltText('Signature of Dana Reyes')).toBeVisible();
    await expect(d).toContainText('I, Dana Reyes, placed boot No. 2 on the vehicle with plate KMD4821 (NC)');
    await expect(d.locator('.enf-facts div').filter({ hasText: 'Boot number' }).locator('dd')).toHaveText('2');
    await expect(d.locator('dt', { hasText: 'Placed at' })).toHaveCount(0);              // GPS lines are the admins'
    // a card payment: the motorist signed the release on the pay page
    await openRow(page, 'MWE6012');
    const rel = row(page, 'MWE6012').getByTestId('motorist-release-record');
    await expect(rel).toContainText('Ana Ortiz');
    await expect(rel).toContainText('Signed on the pay page');
    await expect(rel.getByAltText('Release signed by Ana Ortiz')).toBeVisible();
    await expect(rel).toContainText('(Release draft-2026-12-14.2)');
    await expect(row(page, 'MWE6012').getByTestId('placement-detail').locator('.enf-facts div').filter({ hasText: 'Boot number' }).locator('dd')).toHaveText('—');
  });

  test('boot a car: one page, the plate and car read from the plate photo, the boot photo, then sign; an already-booted plate refused as the server wrote it', async ({ page }) => {
    const { w, install } = world();
    w.read = { plate: 'KMD4821', state: 'NC', score: 0.93, make: 'Nissan', model: 'Altima', color: 'Black' };
    await install(page); await signIn(page);
    await page.getByTestId('boot-a-car').click();
    const form = page.getByTestId('place-form');
    const missing = page.getByTestId('place-missing');

    // One page: the agent's only property is picked; nothing to type before the plate photo
    await expect(form).toBeVisible();
    await expect(page.getByLabel('Property', { exact: true })).toHaveValue('p1');
    await expect(page.getByLabel('Property', { exact: true }).locator('option')).toHaveText(['Select property', MAYFIELD]);
    await expect(form).toContainText('Put the boot on and the sticker on the window, then take the two photos.');
    await expect(form.getByLabel('Plate', { exact: true })).toHaveCount(0);
    await expect(missing).toHaveText('Still needed: photo of the plate, photo of the boot on the car');
    await expect(page.getByRole('button', { name: 'Submit' })).toBeDisabled();
    await shot(page, '12-place-form');

    // Either photo can come from the camera or the phone's library (owner, 2026-12-21): no capture attribute.
    for (const id of ['place-plate-photo', 'place-photo']) await expect(page.getByTestId(id)).not.toHaveAttribute('capture', /.*/);

    // the plate photo is read: plate, state and car filled in
    await page.getByTestId('place-plate-photo').setInputFiles({ name: 'plate.jpg', ...jpg });
    await expect(page.getByTestId('place-plate-read')).toHaveText("Read from the photo: Black Nissan Altima. Fix the plate if it's wrong.");
    await expect(page.getByLabel('Plate', { exact: true })).toHaveValue('KMD4821');
    await expect(page.getByLabel('State', { exact: true })).toHaveValue('NC');
    await expect(missing).toHaveText('Still needed: photo of the boot on the car');
    await page.getByTestId('place-photo').setInputFiles({ name: 'boot.jpg', ...jpg });
    await expect(missing).toHaveText('');
    // the optional details stay folded away
    await page.getByText('More details (optional)').click();
    await page.getByLabel('Boot number').fill(' 7 ');
    await page.getByLabel('Location on property').fill('Building C, row 2');
    await shot(page, '13-place-photos');
    await page.getByRole('button', { name: 'Submit' }).click();

    // Sign to confirm: the agent's own name, no typing
    const sign = page.getByTestId('place-sign');
    await expect(sign).toBeVisible();
    await expect(sign).toContainText('Black Nissan Altima');
    await expect(sign.getByLabel('Full name')).toHaveCount(0);
    await expect(page.getByTestId('attestation')).toContainText('I, Dana Reyes, placed boot No. 7 on the vehicle with plate KMD4821 (NC) on ');
    await expect(page.getByTestId('attestation')).toContainText('The plate, photo and location I submitted are accurate.');
    await expect(page.getByRole('button', { name: 'Sign and place' })).toBeDisabled();
    await drawSignature(page);
    await expect(page.getByTestId('sig-state')).toHaveText('Signed');
    await shot(page, '14-place-signed');

    // the server refuses (that plate already has a boot on it): shown as written, the draft is kept
    await page.getByRole('button', { name: 'Sign and place' }).click();
    await expect(page.getByTestId('place-error')).toContainText('KMD4821 already has a boot on it.');
    await expect(sign).toBeVisible();
    await shot(page, '15-place-refused');

    // back to fix the plate: the signature is cleared and asked for again
    await page.getByRole('button', { name: '‹ Back to the photos' }).click();
    await page.getByLabel('Plate', { exact: true }).fill('KMD4822');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByTestId('sig-state')).toHaveText('Not signed');
    await expect(page.getByTestId('sig-hint')).toHaveText('You changed the details, so please sign again');
    await drawSignature(page);

    // place: straight to the new placement
    await page.getByRole('button', { name: 'Sign and place' }).click();
    await expect(row(page, 'KMD4822').getByTestId('placement-detail')).toContainText('Waiting for payment');
    await expect(row(page, 'KMD4822')).toContainText('boot No. 7');
    await expect(page.getByLabel('Boots on cars').locator('dd')).toHaveText(['4', '2']);
    const lock = w.calls.filter((c) => c.route === 'lock').at(-1)!;
    expect(lock.body).toEqual({
      plate_text: 'KMD4822', plate_state: 'NC', property_id: 'p1', boot_number: '7', plate_photo_path: 'boot-photos/ll/new/plate-1.jpg',
      plate_read: 'KMD4821', photo_path: 'boot-photos/ll/new/lock-1.jpg', signature_path: 'boot-photos/ll/new/sig-1.png', signed_name: 'Dana Reyes',
      vehicle_make: 'Nissan', vehicle_model: 'Altima', vehicle_color: 'Black', notes: 'Location: Building C, row 2',
    });
    expect(w.calls.filter((c) => c.route === 'read-plate').map((c) => c.body)).toEqual([{ photo_path: 'boot-photos/ll/new/plate-1.jpg' }]);
    const uploads = w.calls.filter((c) => c.route === 'photo-url').map((c) => c.body);
    expect(uploads.map((b) => b.kind)).toEqual(['plate', 'lock', 'signature', 'signature']);
    expect(uploads.every((b) => !('deployment_id' in b) && !('boot_id' in b))).toBe(true);   // a new placement: nothing to point at yet
    await shot(page, '16-place-done');
  });

  test('boot a car: a plate the reader cannot read is typed', async ({ page }) => {
    const { w, install } = world(); await install(page); await signIn(page);
    await page.getByTestId('boot-a-car').click();
    await page.getByTestId('place-plate-photo').setInputFiles({ name: 'plate.jpg', ...jpg });
    await expect(page.getByTestId('place-plate-read')).toHaveText("Couldn't read the plate. Type it, or retake the photo.");
    await expect(page.getByLabel('Plate', { exact: true })).toHaveValue('');
    await expect(page.getByTestId('place-missing')).toHaveText('Still needed: plate, photo of the boot on the car');
    await page.getByLabel('Plate', { exact: true }).fill('tst 900');
    await page.getByTestId('place-photo').setInputFiles({ name: 'boot.jpg', ...jpg });
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByTestId('attestation')).toContainText('placed a boot on the vehicle with plate TST900 (NC)');
    await drawSignature(page);
    await page.getByRole('button', { name: 'Sign and place' }).click();
    await expect(row(page, 'TST900').getByTestId('placement-detail')).toContainText('Waiting for payment');
    const lock = w.calls.filter((c) => c.route === 'lock').at(-1)!.body;
    expect(lock.plate_text).toBe('TST900');
    expect(lock.plate_read).toBeUndefined();
  });

  test('card: an amount below the fee can be signed and sent to Square', async ({ page }) => {
    const { install } = world(); await install(page); await signIn(page);
    await openRow(page, 'KMD4821');
    const d = row(page, 'KMD4821').getByTestId('placement-detail');
    await d.getByRole('button', { name: 'Charge card' }).click();
    const form = d.getByTestId('card-form');
    await expect(form.getByLabel('Amount to charge')).toHaveValue('250.00');
    await form.getByLabel('Amount to charge').fill('150');
    await form.getByLabel("Motorist's full name").fill('Jane Doe');
    await expect(form.getByTestId('card-release')).toContainText('I, Jane Doe, paid $150.00 by card to Dana Reyes of LotLogic on ');
    await drawSignature(page);
    await expect(form.getByTestId('sig-state')).toHaveText('Signed');
    await expect(form.getByTestId('card-missing')).toHaveText('');
    await expect(form.getByRole('button', { name: 'Charge $150 on Square' })).toBeEnabled();
  });

  test('cash: the motorist reads and signs the release; a short amount is refused; then mark removed', async ({ page }) => {
    const { w, install } = world(); await install(page); await signIn(page);
    await openRow(page, 'KMD4821');
    const d = row(page, 'KMD4821').getByTestId('placement-detail');
    await d.getByRole('button', { name: 'Take cash' }).click();
    const form = d.getByTestId('cash-form');
    await expect(form.getByLabel('Cash you took')).toHaveValue('250.00');
    await form.getByLabel("Motorist's full name").fill('Jane Doe');
    const release = form.getByTestId('motorist-release');
    await expect(release).toContainText('I, Jane Doe, paid $250.00 in cash to Dana Reyes of LotLogic on ');
    await expect(release).toContainText('to have boot No. 2 removed from the vehicle with plate KMD4821. I confirm the boot was removed in my presence and that I have inspected the vehicle and its wheel. I release LotLogic, its agents and the property from any claim of damage arising from the boot or its removal. (Release draft-2026-12-14.2)');
    await drawSignature(page);
    await expect(form.getByTestId('sig-state')).toHaveText('Signed');
    // changing the amount (or the name) clears the motorist's signature
    await form.getByLabel('Cash you took').fill('200');
    await expect(form.getByTestId('sig-state')).toHaveText('Not signed');
    await expect(form.getByTestId('cash-missing')).toHaveText("Still needed: the motorist's signature");
    await expect(form.getByRole('button', { name: 'Record cash and release' })).toBeDisabled();
    await form.getByLabel('Cash you took').fill('250');
    await drawSignature(page);
    await expect(form.getByTestId('cash-missing')).toHaveText('');
    await shot(page, '20-cash-signed');
    await form.getByRole('button', { name: 'Record cash and release' }).click();
    await expect(d.getByTestId('notice')).toContainText(/Paid \$250\.00 cash at \d{1,2}:\d{2} [AP]M to Dana Reyes/);
    await expect(d.getByTestId('notice')).toContainText(`Take the boot off with its key at ${MAYFIELD}, then mark it removed.`);
    expect(w.calls.filter((c) => c.route === 'cash').at(-1)!.body).toMatchObject({
      deployment_id: 'd2', amount_cents: 25000, motorist_name: 'Jane Doe', signature_path: 'boot-photos/ll/d2/msig-1.png',
    });
    expect(w.calls.filter((c) => c.route === 'photo-url').at(-1)!.body).toMatchObject({ kind: 'motorist', deployment_id: 'd2' });
    const rel = d.getByTestId('motorist-release-record');
    await expect(rel).toContainText("Signed on the agent's phone");
    await expect(rel.getByAltText('Release signed by Jane Doe')).toBeVisible();
    await expect(d.getByTestId('placement-actions').getByRole('button')).toHaveText(['Mark removed']);
    await expect(row(page, 'KMD4821')).toContainText('Released, take it off');
    await shot(page, '21-cash-released');

    // off the car: the time, the amount collected and whether a tow was dispatched are required; the note is not
    await d.getByRole('button', { name: 'Mark removed' }).click();
    const rf = d.getByTestId('remove-form');
    await expect(rf.getByLabel('Time the boot came off')).not.toHaveValue('');           // now, to correct if needed
    await expect(rf.getByLabel('Amount collected ($)')).toHaveValue('250.00');            // what was paid, to correct
    await rf.getByLabel('Amount collected ($)').fill('');
    await rf.getByRole('button', { name: 'Mark removed' }).click();
    await expect(d.getByTestId('remove-error')).toHaveText('Still needed: how much was collected ($0 if nothing), whether a tow was dispatched.');
    expect(w.calls.filter((c) => c.route === 'removed')).toHaveLength(0);
    await rf.getByLabel('Time the boot came off').fill('00:01');                       // after now: read as yesterday
    await rf.getByLabel('Amount collected ($)').fill('150');
    await rf.getByRole('radio', { name: 'No' }).check();
    await rf.getByLabel('Notes').fill('Could only pay $150, OK by dispatch');
    await shot(page, '22a-remove-form');
    await rf.getByRole('button', { name: 'Mark removed' }).click();
    await expect(d.getByTestId('toast')).toHaveText('Marked removed.');
    await expect(d.getByTestId('placement-actions')).toHaveCount(0);
    const sent = w.calls.filter((c) => c.route === 'removed').at(-1)!.body;
    expect(sent).toMatchObject({ deployment_id: 'd2', collected_cents: 15000, tow_dispatched: false, note: 'Could only pay $150, OK by dispatch' });
    expect(Date.parse(sent.removed_at)).toBeLessThanOrEqual(Date.now() + 5 * 60 * 1000);
    await expect(row(page, 'KMD4821')).toContainText('Removed');
    await shot(page, '22-removed');
  });

  test('dispatch tow: any agent texts the tow company once; the button is gone after, and Mark removed says a tow went', async ({ page }) => {
    const { w, install } = world(); await install(page); await signIn(page);
    await openRow(page, 'KMD4821');
    const d = row(page, 'KMD4821').getByTestId('placement-detail');
    await d.getByRole('button', { name: 'Dispatch tow' }).click();
    const f = d.getByTestId('tow-form');
    await expect(f).toContainText('This texts N Style Towing LLC the plate, car, property, boot number and photo for KMD4821 right now.');
    await expect(f.getByTestId('tow-call')).toHaveText("N Style Towing LLC's line: (704) 555-0100");
    await expect(f.getByTestId('tow-call').getByRole('link')).toHaveAttribute('href', 'tel:+17045550100');
    w.smsFails = true;
    await f.getByRole('button', { name: 'Text N Style Towing LLC' }).click();
    await expect(d.getByTestId('tow-error')).toHaveText("The text to N Style Towing LLC didn't send. Call them at +17045550100.");
    w.smsFails = false;
    await f.getByRole('button', { name: 'Text N Style Towing LLC' }).click();
    await expect(d.getByTestId('toast')).toHaveText('Tow request texted to N Style Towing LLC.');
    await expect(d.getByTestId('notice').first()).toContainText('Tow dispatched at');
    await expect(d.getByTestId('notice').first()).toContainText('Texted to N Style Towing LLC by Dana Reyes. Waiting for them to text back to confirm.');
    await expect(d.getByTestId('tow-call')).toHaveText("N Style Towing LLC's line: (704) 555-0100");
    await expect(d.getByTestId('placement-actions').getByRole('button')).toHaveText(['Show pay QR', 'Charge card', 'Take cash', 'Release without payment', 'Emergency release']);
    expect(w.calls.filter((c) => c.route === 'tow')).toHaveLength(2);
    expect(w.calls.filter((c) => c.route === 'tow').at(-1)!.body).toMatchObject({ deployment_id: 'd2' });
    await shot(page, '25-tow-dispatched');
  });

  test('dispatch tow while texts are off: call the tow company from the form, then log it', async ({ page }) => {
    const { w, install } = world();
    w.placements.find((x) => x.id === 'd2')!.tow_by_text = false;
    await install(page); await signIn(page);
    await openRow(page, 'KMD4821');
    const d = row(page, 'KMD4821').getByTestId('placement-detail');
    await d.getByRole('button', { name: 'Dispatch tow' }).click();
    const f = d.getByTestId('tow-form');
    await expect(f).toContainText("Texts to the tow company aren't working right now. Call N Style Towing LLC");
    await expect(f.getByTestId('tow-call-button')).toHaveText('Call N Style Towing LLC: (704) 555-0100');
    await expect(f.getByTestId('tow-call-button')).toHaveAttribute('href', 'tel:+17045550100');
    await expect(f.getByRole('button', { name: /^Text / })).toHaveCount(0);
    await f.getByRole('button', { name: 'I called them' }).click();
    await expect(d.getByTestId('toast')).toHaveText('Logged: you called N Style Towing LLC for the tow.');
    await expect(d.getByTestId('notice').first()).toContainText('Tow called in at');
    await expect(d.getByTestId('notice').first()).toContainText('Called in to N Style Towing LLC by Dana Reyes.');
    expect(w.calls.filter((c) => c.route === 'tow').at(-1)!.body).toMatchObject({ deployment_id: 'd2', called: true });
    await shot(page, '27-tow-call');
  });

  test('taking off a boot marked for tow: was the car towed? No texts the tow company a cancellation', async ({ page }) => {
    const { w, install } = world();
    const p = w.placements.find((x) => x.id === 'd4')!;
    p.tow = { at: iso(900e3), by: 'Eli Turner', company: 'Advance Towing CLT' };
    await install(page); await signIn(page);
    await openRow(page, 'TXL9034');
    const d = row(page, 'TXL9034').getByTestId('placement-detail');
    await d.getByRole('button', { name: 'Mark removed' }).click();
    const rf = d.getByTestId('remove-form');
    await expect(rf).toContainText('Was the car towed?');
    await expect(rf).toContainText('A tow was dispatched to Advance Towing CLT. No texts them a cancellation.');
    await expect(rf).not.toContainText('Was a tow dispatched?');
    await rf.getByLabel('Amount collected ($)').fill('0');
    await rf.getByRole('button', { name: 'Mark removed' }).click();
    await expect(d.getByTestId('remove-error')).toHaveText('Still needed: whether the car was towed.');
    await rf.getByRole('radio', { name: 'No' }).check();
    await shot(page, '26-remove-after-tow');
    await rf.getByRole('button', { name: 'Mark removed' }).click();
    await expect(d.getByTestId('toast')).toHaveText('Marked removed. Tow cancellation texted to Advance Towing CLT.');
    expect(w.calls.filter((c) => c.route === 'removed').at(-1)!.body).toMatchObject({ deployment_id: 'd4', collected_cents: 0, towed: false });
    expect(w.calls.filter((c) => c.route === 'removed').at(-1)!.body.tow_dispatched).toBeUndefined();
  });

  test('release without payment: a driver sees the server refuse it', async ({ page }) => {
    const { install } = world(); await install(page); await signIn(page);
    await openRow(page, 'KMD4821');
    const d = row(page, 'KMD4821').getByTestId('placement-detail');
    await d.getByRole('button', { name: 'Release without payment' }).click();
    await d.getByLabel('Why the fee is waived').fill('Office asked, wrong car booted');
    await d.getByRole('button', { name: 'Waive and release' }).click();
    await expect(d.getByTestId('waive-error')).toHaveText('Only dispatch or an admin can waive the fee.');
    await shot(page, '23-waive-refused');
  });

  test('emergency release needs a reason and 20 characters', async ({ page }) => {
    const { w, install } = world(); await install(page); await signIn(page);
    await openRow(page, 'KMD4821');
    const d = row(page, 'KMD4821').getByTestId('placement-detail');
    await d.getByRole('button', { name: 'Emergency release' }).click();
    await expect(d.getByTestId('emergency-form')).toContainText('This releases the boot now, paid or not, and is logged permanently. Open it with its key, then mark it removed.');
    await d.getByRole('button', { name: 'Release now' }).click();
    await expect(d.getByRole('alert')).toHaveText('Pick a reason.');
    await d.getByLabel('Reason').selectOption('medical');
    await d.getByLabel('What happened').fill('Too short');
    await d.getByRole('button', { name: 'Release now' }).click();
    await expect(d.getByRole('alert')).toContainText('at least 20 characters');
    expect(w.calls.filter((c) => c.route === 'emergency')).toHaveLength(0);
    await d.getByLabel('What happened').fill('Owner collapsed; EMS asked us to free the car');
    await shot(page, '24-emergency');
    await d.getByRole('button', { name: 'Release now' }).click();
    await expect(d.getByTestId('notice')).toContainText('Emergency release');
    await expect(d.getByTestId('toast')).toHaveText('Emergency release recorded. Open the boot with its key, then mark it removed.');
    await expect(d.getByTestId('placement-actions').getByRole('button')).toHaveText(['Mark removed']);
    expect(w.calls.find((c) => c.route === 'emergency')?.body).toMatchObject({ deployment_id: 'd2', reason: 'medical' });
  });
});

// The live scanner: the phone's camera in the page (a canvas stream here), a frame at a time to boot-portal
// scan-plate until a plate is read; then the picture freezes with the plate boxed and the plate is checked.
test.describe('Check a plate with the live scanner @desktop-only', () => {
  // A camera for the page: a moving canvas as the video stream, so no browser flag or device is needed.
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const md: any = navigator.mediaDevices ?? {};
      if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: md });
      md.getUserMedia = async () => {
        const c = document.createElement('canvas'); c.width = 640; c.height = 480;
        const g = c.getContext('2d')!;
        let n = 0;
        setInterval(() => { g.fillStyle = n++ % 2 ? '#445566' : '#556677'; g.fillRect(0, 0, 640, 480); g.fillStyle = '#eee'; g.fillRect(200, 180, 220, 80); }, 100);
        return (c as any).captureStream(10);
      };
    });
  });

  test('the camera reads the plate, locks on it and answers; Scan next car goes again; the frame becomes the plate photo', async ({ page }) => {
    const { w, install } = world(); await install(page); await signIn(page);
    const none = { plate: null, state: null, score: null, make: null, model: null, color: null };
    const answers: Record<string, object> = {
      PNX4821: { verdict: 'resident', detail: { unit: '4B', plate: 'PNX4821', vehicle: 'white Honda Civic' } },
      HJK2207: { verdict: 'not_registered', detail: { plate: 'HJK2207' } },
    };
    await page.route((u) => u.href.startsWith(`${API}/boot-approvals/plate-check`), (r: Route) => {
      const plate = String(new URL(r.request().url()).searchParams.get('plate'));
      return r.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ plate, property_id: 'p1', property_name: MAYFIELD, strip_mall: false, ...answers[plate] }) });
    });
    // two frames with nothing, a weak read the next frame confirms
    w.scans = [
      { read: none, box: null }, { read: none, box: null },
      { read: { ...none, plate: 'PNX4821', state: 'NC', score: 0.62 }, box: null },
      { read: { ...none, plate: 'PNX4821', state: 'NC', score: 0.64, make: 'Honda', model: 'Civic', color: 'White' }, box: { xmin: 200, ymin: 180, xmax: 420, ymax: 260 } },
    ];
    await page.getByTestId('check-a-plate').click();
    const flow = page.getByTestId('plate-check');
    const scanner = flow.getByTestId('live-scanner');
    await expect(scanner).toHaveAttribute('data-state', 'locked', { timeout: 20_000 });
    await expect(scanner.getByTestId('scan-box')).toBeVisible();
    await expect(flow.getByTestId('check-plate')).toHaveValue('PNX4821');
    const verdict = flow.getByTestId('check-verdict');
    await expect(verdict).toHaveAttribute('data-verdict', 'resident');
    await expect(verdict).toContainText('DO NOT BOOT');
    await expect(flow.getByTestId('check-boot')).toHaveCount(0);
    const frames = w.calls.filter((c) => c.route === 'scan-plate');
    expect(frames).toHaveLength(4);                                  // it stopped asking once it locked
    expect(frames[0].body.image).toMatch(/^\/9j\//);                 // a base64 JPEG
    await shot(page, '37-live-scan-do-not-boot');

    // the next car: a sure read locks on the first frame, and offers the boot with the frame as the plate photo
    w.scans = [{ read: { ...none, plate: 'HJK2207', state: 'SC', score: 0.93, make: 'Kia', model: 'Soul', color: 'Blue' }, box: { xmin: 100, ymin: 100, xmax: 300, ymax: 170 } }];
    await flow.getByTestId('scan-next').click();
    await expect(verdict).toHaveAttribute('data-verdict', 'not_registered', { timeout: 20_000 });
    await expect(scanner).toHaveAttribute('data-state', 'locked');
    expect(w.calls.filter((c) => c.route === 'scan-plate')).toHaveLength(5);
    await shot(page, '38-live-scan-no-parking-pass');
    await expect(flow.getByTestId('check-boot')).toHaveText('Boot this car');
    expect(w.calls.filter((c) => c.route === 'photo-url' && c.body.kind === 'plate')).toHaveLength(2);
    await flow.getByTestId('check-boot').click();
    const form = page.getByTestId('place-form');
    await expect(form.getByLabel('Plate', { exact: true })).toHaveValue('HJK2207');
    await expect(form.getByLabel('State')).toHaveValue('SC');
    await expect(form.getByTestId('place-missing')).toHaveText('Still needed: photo of the boot on the car');
  });

  test('the scanner pauses after its frame budget and goes on with a tap; a photo is one tap away', async ({ page }) => {
    const { w, install } = world(); await install(page); await signIn(page);
    await page.getByTestId('check-a-plate').click();
    const flow = page.getByTestId('plate-check');
    const scanner = flow.getByTestId('live-scanner');
    await expect(scanner).toHaveAttribute('data-state', 'paused', { timeout: 45_000 });
    expect(w.calls.filter((c) => c.route === 'scan-plate')).toHaveLength(20);
    await scanner.getByTestId('scan-resume').click();
    await expect(scanner).toHaveAttribute('data-state', 'scanning');
    await flow.getByTestId('scan-use-photo').click();
    await expect(flow.getByTestId('live-scanner')).toHaveCount(0);
    await expect(flow.getByTestId('check-scan')).toBeVisible();
    await flow.getByTestId('scan-use-live').click();
    await expect(flow.getByTestId('live-scanner')).toBeVisible();
  });
});

test.describe('Enforcement tab for a LotLogic admin @desktop-only', () => {
  test('an admin keeps the placements, the agents and the payments; no pay sticker, no boot registry', async ({ page }) => {
    const { w, install } = world(); w.admin = true; await install(page);
    await signIn(page, 'admin');
    const tiles = page.getByLabel('Boots on cars');
    await expect(tiles.locator('dt')).toHaveText(['On cars', 'To take off']);
    await expect(tiles.locator('dd')).toHaveText(['3', '2']);
    await expect(page.getByTestId('placement-row')).toHaveCount(4);
    // the admin's tabs: Boots, Requests, Payments, Agents (no pay sticker: owner, 2026-12-24)
    await expect(enfTabs(page)).toHaveText(['Boots (3)', 'Requests', 'Payments', 'Agents']);
    await expect(page.getByTestId('enf-properties')).toHaveCount(0);
    await enfTab(page, 'payments');
    await expect(page.getByTestId('enf-payments')).toBeVisible();
    await enfTab(page, 'agents');
    await expect(page.getByTestId('enf-agents')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add boot' })).toHaveCount(0);

    await expect(page.getByTestId('pay-sticker')).toHaveCount(0);
    await shot(page, '30-admin-agents');

    // an admin sees where a boot was placed
    await enfTab(page, 'boots');
    await openRow(page, 'KMD4821');
    await expect(row(page, 'KMD4821').getByTestId('placement-detail')).toContainText('No GPS recorded');
    await page.getByTestId('boot-a-car').click();
    await expect(page.getByTestId('place-form')).toBeVisible();
    await shot(page, '31-admin-place-form');
  });

  test('an admin may waive the fee', async ({ page }) => {
    const { w, install } = world(); w.admin = true; await install(page);
    await signIn(page, 'admin');
    await openRow(page, 'KMD4821');
    const d = row(page, 'KMD4821').getByTestId('placement-detail');
    await d.getByRole('button', { name: 'Release without payment' }).click();
    await d.getByLabel('Why the fee is waived').fill('Office asked, wrong car booted');
    await d.getByRole('button', { name: 'Waive and release' }).click();
    await expect(d.getByTestId('notice')).toContainText('Fee waived');
    expect(w.calls.filter((c) => c.route === 'unlock').at(-1)!.body).toEqual({ deployment_id: 'd2', waive: true, note: 'Office asked, wrong car booted' });
  });
});

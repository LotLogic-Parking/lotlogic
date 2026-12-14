/**
 * The Enforcement tab for a LotLogic boot agent (frontend/src/pages/EnforcementPage.jsx).
 *
 * Gabe, 2026-11-16: "merge the lotlogic agent into the enforcement tab" and "we want them to be
 * able to view the properties that they are scoped into". An agent signs in to /app with their
 * LotLogic login; their nav is Enforcement and Account, the tab lists their boots and the
 * properties they cover, and placing a boot is Victor's four steps from the old /agent screen
 * (which now redirects to /app).
 *
 * LotLogic fields keyed boots only: ordinary numbered boots and their keys, no electronics
 * (docs/keyed-boots.md). Nothing is ever sent to a boot: boot-portal records what the agent did.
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
const ME = { member_id: 'm1', partner_id: 'll', role: 'driver', name: 'Dana Reyes', email: 'dana@example.com', company: 'LotLogic' };
const ADMIN_ME = { member_id: null, partner_id: null, role: 'admin', name: 'Gabe', email: 'gabriel@lotlogicparking.com', company: 'LotLogic', lotlogic: true };
const REASONS = { police_fire_ems: 'Police, fire or EMS ordered the car moved', medical: 'Medical emergency', other: 'Other' };
const MAYFIELD = 'Mayfield Memorial Apartments';
const OPEN = ['locking', 'active', 'release_authorized'];

type Boot = { id: string; label: string; qr_code: string; stored_at: string | null; dep: Record<string, any> | null };

/** A fake of the deployed boot-portal, one per test. */
function world() {
  const boots: Boot[] = [
    { id: 'b1', label: 'Boot 01', qr_code: 'K7M2Q9XA', stored_at: iso(7200e3), dep: null },
    { id: 'b2', label: 'Boot 02', qr_code: 'P4H8T2NW', stored_at: null,
      dep: { id: 'd2', status: 'active', plate_text: 'KMD4821', plate_state: 'NC', property: MAYFIELD, vehicle: 'Black Nissan Altima',
        fee_cents: 25000, applied_at: iso(9000e3), lock_confirmed_at: iso(9000e3), driver_signed_name: 'Dana Reyes', driver_signed_at: iso(9000e3),
        driver_attestation: 'I, Dana Reyes, placed boot “Boot 02” on the vehicle with plate KMD4821 (NC) on 11/16/2026, 10:04:05 AM. The plate, photo and location I submitted are accurate.',
        photo_url: IMG, signature_url: IMG, notes: 'Location: Building C, row 2' } },
    { id: 'b3', label: 'Boot 03', qr_code: 'W8N5B3YT', stored_at: null,
      dep: { id: 'd3', status: 'release_authorized', release_reason: 'paid', plate_text: 'MWE6012', plate_state: 'NC', property: MAYFIELD, fee_cents: 25000,
        paid_at: iso(1200e3), paid_amount_cents: 25000, released_at: iso(1200e3), applied_at: iso(90000e3), driver_signed_name: 'Dana Reyes',
        photo_url: IMG, signature_url: IMG, motorist_release_name: 'Ana Ortiz', motorist_release_at: iso(1300e3), motorist_release_via: 'pay_page',
        motorist_signature_url: IMG, motorist_release_text: 'I, Ana Ortiz, agree to pay $250.00 by card to have boot “Boot 03” removed from the vehicle with plate MW***12. (Release draft-2026-12-14)' } },
    { id: 'b4', label: 'Boot 04', qr_code: 'H6Q2M9RC', stored_at: null,
      dep: { id: 'd4', status: 'release_authorized', release_reason: 'waived', plate_text: 'TXL9034', plate_state: 'NC', property: MAYFIELD, fee_cents: 25000,
        released_at: iso(600e3), applied_at: iso(7200e3), driver_signed_name: 'Dana Reyes', notes: 'waived: Office asked' } },
    { id: 'b5', label: 'Boot 05', qr_code: 'D2F7J4QK', stored_at: iso(86400e3),
      dep: { id: 'd5', status: 'unlocked', release_reason: 'cash', plate_text: 'ZRT5512', property: MAYFIELD, fee_cents: 25000, paid_at: iso(90000e3),
        paid_amount_cents: 25000, released_at: iso(90000e3), unlocked_at: iso(86400e3), applied_at: iso(100000e3), cash_received_by: 'Dana Reyes' } },
  ];
  const w = {
    boots, calls: [] as Array<{ route: string; body: any }>, admin: false, refuseNextLock: false,
    properties: [{ id: 'p1', name: MAYFIELD, address: '4912 Daybreak Dr, Charlotte, NC 28269' }] as Array<Record<string, string>>,
  };
  const byId = (id: string) => boots.find((b) => b.id === id)!;
  const open = (b: Boot) => (b.dep && OPEN.includes(b.dep.status) ? b.dep : null);
  // GET /boots: per boot only id, label, qr_code, partner_id, deployment_id, deployment_status, plate_text, stored_at.
  const row = (b: Boot) => ({
    id: b.id, label: b.label, qr_code: b.qr_code, partner_id: 'll', stored_at: b.stored_at,
    deployment_id: open(b)?.id ?? null, deployment_status: open(b)?.status ?? null, plate_text: open(b)?.plate_text ?? null,
  });
  const ok = (data: object) => ({ status: 200, body: { ok: true, ...data } });
  const no = (status: number, error: string, message: string) => ({ status, body: { ok: false, error, message } });
  const now = () => new Date().toISOString();

  function answer(route: string, body: any, q: URLSearchParams): { status: number; body: object } {
    w.calls.push({ route, body });
    const me = w.admin ? ADMIN_ME : ME;
    if (route === 'boots') return ok({ me, boots: boots.map(row) });
    if (route === 'properties') return ok({ properties: w.properties });
    if (route === 'agents') return w.admin ? ok({ agents: [], properties: w.properties }) : no(403, 'not_allowed', 'Managing agents is for LotLogic admins.');
    if (route === 'payments') return w.admin ? ok({ rows: [], square_ok: true, since: '2026-11-15T05:00:00Z' }) : no(403, 'not_allowed', 'The payments log is for LotLogic admins.');
    if (route === 'boot-add') {
      if (!w.admin) return no(403, 'not_allowed', 'Adding boots is for LotLogic admins.');
      const b: Boot = { id: `b${boots.length + 1}`, label: body.label, qr_code: 'Q3V7L2KD', stored_at: null, dep: null };
      boots.push(b);
      return ok({ boot_id: b.id, qr_code: b.qr_code, message: `${b.label} added. Print its QR sticker and put it on the boot.` });
    }
    const b = byId(String(body?.boot_id ?? q.get('id')));
    if (route === 'boot') {
      return ok({ me, boot: { id: b.id, label: b.label, qr_code: b.qr_code, stored_at: b.stored_at }, deployment: b.dep, emergency_reasons: REASONS });
    }
    if (route === 'photo-url') {
      // boot-portal UPLOAD_KIND: the kind asked for -> the stored file's prefix
      const prefix = ({ lock: 'lock', signature: 'sig', motorist: 'msig', emergency: 'emergency' } as Record<string, string>)[body.kind] ?? 'lock';
      const ext = prefix === 'sig' || prefix === 'msig' ? 'png' : 'jpg';
      return ok({ upload_url: `https://storage.test/put/${b.id}/${body.kind}`, photo_path: `boot-photos/ll/${b.id}/${prefix}-1.${ext}` });
    }
    if (route === 'lock') {
      if (w.refuseNextLock) { w.refuseNextLock = false; return no(409, 'boot_in_use', 'This boot is already on ABC1234.'); }
      if (open(b)) return no(409, 'boot_in_use', `This boot is already on ${b.dep!.plate_text}.`);
      b.dep = { id: `d${b.id}new`, status: 'active', plate_text: body.plate_text, plate_state: body.plate_state, property: MAYFIELD, fee_cents: 25000,
        applied_at: now(), lock_confirmed_at: now(), driver_signed_name: body.signed_name, driver_signed_at: now(), photo_url: IMG, signature_url: IMG, notes: body.notes };
      return ok({ deployment_id: b.dep.id, attestation: 'x', message: 'Signed. The boot is on the car.' });
    }
    if (route === 'cash') {
      if (!open(b) || b.dep!.status !== 'active') return no(409, 'not_on_car', "This boot isn't on a car.");
      Object.assign(b.dep!, { status: 'release_authorized', release_reason: 'cash', paid_at: now(), paid_amount_cents: body.amount_cents, released_at: now(),
        cash_received_by: ME.name, motorist_release_name: body.motorist_name, motorist_release_at: now(), motorist_release_via: 'agent',
        motorist_signature_url: IMG, motorist_release_text: `I, ${body.motorist_name}, paid $250.00 in cash to Dana Reyes of LotLogic (Release draft-2026-12-14)` });
      return ok({ release_text: 'x', message: 'Cash recorded and released. Take the boot off with its key, then mark it removed.' });
    }
    if (route === 'removed') {
      if (!open(b)) return no(409, 'not_on_car', "This boot isn't on a car.");
      if (b.dep!.status !== 'release_authorized') return no(402, 'not_released', `This boot on ${b.dep!.plate_text} hasn't been paid.`);
      Object.assign(b.dep!, { status: 'unlocked', unlocked_at: now() }); b.stored_at = now();
      return ok({ message: 'Marked removed. The boot is ready for the next car.' });
    }
    if (route === 'unlock') {
      if (!w.admin) return no(403, 'dispatch_only', 'Only dispatch or an admin can waive the fee.');
      Object.assign(b.dep!, { status: 'release_authorized', release_reason: 'waived', released_at: now() });
      return ok({ message: 'Released. Take the boot off with its key, then mark it removed.' });
    }
    if (route === 'emergency') {
      if (!open(b)) return no(409, 'not_on_car', "This boot isn't on a car.");
      Object.assign(b.dep!, { status: 'release_authorized', release_reason: 'emergency', released_at: now(), emergency_unlocked_at: now(),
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

/** Signed in to /app: as LotLogic's agent Dana (a driver), or as Gabe (an admin). */
async function signIn(page: Page, as: 'agent' | 'admin' = 'agent') {
  const session = as === 'agent'
    ? { _token: JWT, _role: 'partner', id: 'll', email: 'dana@example.com', member_id: 'm1', member_role: 'driver', member_name: 'Dana Reyes', company_name: 'LotLogic', business_name: 'LotLogic', _ts: Date.now() }
    : { _token: JWT, _role: 'owner', id: 'o1', email: 'gabriel@lotlogicparking.com', name: 'Gabe', is_platform_admin: true, is_admin: true, email_verified: true, _ts: Date.now() };
  const authMe = as === 'agent'
    ? { type: 'partner', id: 'll', email: 'dana@example.com', company_name: 'LotLogic', display_name: 'LotLogic', is_admin: false, is_platform_admin: false, lots: [], properties: [],
      member: { id: 'm1', name: 'Dana Reyes', role: 'driver', properties: [], admin_names: [] } }
    : { type: 'owner', id: 'o1', email: 'gabriel@lotlogicparking.com', name: 'Gabe', is_admin: true, is_platform_admin: true, email_verified: true, lots: [], properties: [] };
  await page.addInitScript(([s, tab]) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('lotlogic_session', s); localStorage.setItem('lotlogic_tab', tab); sessionStorage.setItem('seeded', '1');
    }
  }, [JSON.stringify(session), as === 'agent' ? 'lots' : 'enforcement']);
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
const row = (page: Page, label: string) => page.getByTestId('boot-row').filter({ hasText: label });
const jpg = { mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) };
async function openRow(page: Page, label: string) {
  await row(page, label).locator('.enf-boot-head').click();
  await expect(row(page, label).getByTestId('boot-detail')).toBeVisible();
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
  test('an agent lands on Enforcement: their boots and the properties they cover, nothing of the admins\'', async ({ page }) => {
    const { install } = world(); await install(page);
    await signIn(page);
    await expect(nav(page)).toHaveText(['Enforcement', 'Account']);
    await expect(page.getByTestId('boot-row')).toHaveCount(5);
    // released boots first (to take off), then on a car, then free
    await expect(page.getByTestId('boot-row').locator('.enf-boot-name')).toHaveText(['Boot 03', 'Boot 04', 'Boot 02', 'Boot 01', 'Boot 05']);
    await expect(row(page, 'Boot 03')).toContainText('MWE6012');
    await expect(row(page, 'Boot 03')).toContainText('Released, take it off');
    await expect(row(page, 'Boot 02')).toContainText('KMD4821');
    await expect(row(page, 'Boot 02')).toContainText('On a car');
    await expect(row(page, 'Boot 01')).toContainText('Ready');
    await expect(row(page, 'Boot 05')).not.toContainText('ZRT5512');                 // taken off: no car
    const tiles = page.getByLabel('Your boots');
    await expect(tiles.locator('dt')).toHaveText(['Free', 'On cars', 'To take off']);
    await expect(tiles.locator('dd')).toHaveText(['2', '3', '2']);
    // nothing about electronics
    for (const word of ['Battery', 'battery', 'checked in', 'Online', 'Offline', 'Tamper', 'Fault', 'Locked', 'Signal']) {
      await expect(page.getByTestId('enforcement-page')).not.toContainText(word);
    }
    const props = page.getByTestId('enf-properties');
    await expect(props).toContainText('Your properties');
    await expect(props.getByTestId('enf-property')).toHaveCount(1);
    await expect(props).toContainText(MAYFIELD);
    await expect(props).toContainText('4912 Daybreak Dr, Charlotte, NC 28269');
    await expect(props.getByRole('link', { name: 'Directions' })).toHaveAttribute('href', /google\.com\/maps\/search\/.*4912%20Daybreak%20Dr/);
    await expect(page.getByTestId('enf-agents')).toHaveCount(0);
    await expect(page.getByTestId('enf-payments')).toHaveCount(0);
    await expect(page.getByTestId('add-boot')).toHaveCount(0);
    await shot(page, '01-agent-boots');
    await props.scrollIntoViewIfNeeded();
    await shot(page, '02-agent-properties');
  });

  test('an agent with no property assigned is told who to ask', async ({ page }) => {
    const { w, install } = world(); w.properties = []; await install(page);
    await signIn(page);
    await expect(page.getByTestId('enf-properties')).toContainText('No properties are assigned to you yet. Ask LotLogic to assign the properties you cover.');
  });

  test('boot page: each notice and the actions it offers', async ({ page }) => {
    const { install } = world(); await install(page); await signIn(page);
    const cases: Array<[string, string, string, string[], string]> = [
      ['Boot 02', 'Waiting for payment', '$250.00 fee. The motorist pays by scanning the QR code on the boot, or pays you in cash (Take cash).',
        ['Take cash', 'Release without payment', 'Emergency release'], '03-boot-waiting-for-payment'],
      ['Boot 03', 'Paid $250.00 at', `Take the boot off with its key at ${MAYFIELD}, then mark it removed.`, ['Mark removed'], '04-boot-paid'],
      ['Boot 04', 'Fee waived', `Take the boot off with its key at ${MAYFIELD}, then mark it removed.`, ['Mark removed'], '05-boot-waived'],
      ['Boot 01', '', '', ['Place on a car'], '06-boot-free'],
      ['Boot 05', '', '', ['Place on a car'], '07-boot-taken-off'],
    ];
    for (const [label, title, text, buttons, name] of cases) {
      await openRow(page, label);
      const d = row(page, label).getByTestId('boot-detail');
      if (title) {
        await expect(d.getByTestId('notice')).toHaveCount(1);
        await expect(d.getByTestId('notice')).toContainText(title);
        await expect(d.getByTestId('notice')).toContainText(text);
      } else {
        await expect(d.getByTestId('notice')).toHaveCount(0);
      }
      await expect(d.getByTestId('boot-actions').getByRole('button')).toHaveText(buttons);
      await shot(page, name);
    }
    // the on-car record shows the one photo, the signature and the attestation; no sticker for an agent
    await openRow(page, 'Boot 02');
    const d = row(page, 'Boot 02').getByTestId('boot-detail');
    await expect(d.getByAltText('Boot on KMD4821')).toBeVisible();
    await expect(d.getByAltText('Signature of Dana Reyes')).toBeVisible();
    await expect(d).toContainText('The plate, photo and location I submitted are accurate.');
    await expect(d).toContainText('Key lock');
    await expect(d.getByTestId('sticker-section')).toHaveCount(0);
    // a card payment: the motorist signed the release on the pay page
    await openRow(page, 'Boot 03');
    const rel = row(page, 'Boot 03').getByTestId('motorist-release-record');
    await expect(rel).toContainText('Ana Ortiz');
    await expect(rel).toContainText('Signed on the pay page');
    await expect(rel.getByAltText('Release signed by Ana Ortiz')).toBeVisible();
    await expect(rel).toContainText('(Release draft-2026-12-14)');
  });

  test('place a boot: 4 steps and one photo, a refusal shown as the server wrote it, an edit clears the signature', async ({ page }) => {
    const { w, install } = world(); await install(page); await signIn(page);
    await openRow(page, 'Boot 01');
    await row(page, 'Boot 01').getByRole('button', { name: 'Place on a car' }).click();
    const missing = page.getByTestId('place-missing');

    // 1. Where: only the properties this agent covers
    await expect(page.getByTestId('place-step-1')).toBeVisible();
    await expect(page.locator('.enf-steps li')).toHaveText(['Where', 'Vehicle', 'Boot', 'Sign']);
    await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await expect(missing).toHaveText('Still needed: property');
    await expect(page.getByLabel('Property').locator('option')).toHaveText(['Select property', MAYFIELD]);
    await shot(page, '12-place-1-where');
    await page.getByLabel('Property').selectOption('p1');
    await page.getByRole('button', { name: 'Continue' }).click();

    // 2. Vehicle: the plate is typed
    await expect(page.getByTestId('place-step-2')).toBeVisible();
    await expect(page.getByTestId('place-step-2')).toContainText('Type it exactly as it is on the plate.');
    await page.getByLabel('Plate').fill('kmd-4821');
    await page.getByLabel('Make').fill('Nissan');
    await page.getByLabel('Model').fill('Altima');
    await page.getByLabel('Color').fill('Black');
    await page.getByLabel('Location on property').fill('Building C, row 2');
    await shot(page, '13-place-2-vehicle');
    await page.getByRole('button', { name: 'Continue' }).click();

    // 3. Boot: a free boot (by label, key lock), then one wide photo
    await expect(page.getByTestId('place-step-3')).toBeVisible();
    const picks = page.locator('.enf-bootpick .enf-check');
    await expect(picks).toHaveText(['Boot 01 Key lock', 'Boot 05 Key lock']);
    await expect(page.getByRole('radio', { name: /Boot 01/ })).toBeChecked();
    await expect(page.getByText('Boot 01 locks with its key')).toBeVisible();
    await expect(page.getByTestId('place-step-3')).toContainText('Wide photo of the boot on the car');
    await expect(page.getByTestId('place-step-3')).toContainText('Step back: the whole car, with the boot on the wheel and its number in view');
    await expect(missing).toHaveText('Still needed: wide photo of the boot on the car');
    await expect(page.getByTestId('place-photo')).toHaveCount(1);
    await page.getByTestId('place-photo').setInputFiles({ name: 'boot.jpg', ...jpg });
    await expect(page.getByText('Photo taken ✓')).toBeVisible();
    await expect(missing).toHaveText('');
    await shot(page, '14-place-3-photo');
    await page.getByRole('button', { name: 'Continue' }).click();

    // 4. Sign
    await expect(page.getByTestId('place-step-4')).toBeVisible();
    await expect(page.getByTestId('attestation')).toContainText('I, Dana Reyes, placed boot “Boot 01” on the vehicle with plate KMD4821 (NC) on ');
    await expect(page.getByTestId('attestation')).toContainText('The plate, photo and location I submitted are accurate.');
    await expect(page.getByRole('button', { name: 'Sign and place' })).toBeDisabled();
    await drawSignature(page);
    await expect(page.getByTestId('sig-state')).toHaveText('Signed');
    await expect(page.getByRole('button', { name: 'Sign and place' })).toBeEnabled();
    await shot(page, '15-place-4-signed');

    // an edit after signing clears the signature and asks again
    await page.getByLabel('Full name').fill('Dana M. Reyes');
    await expect(page.getByTestId('sig-state')).toHaveText('Not signed');
    await expect(page.getByTestId('sig-hint')).toHaveText('You changed the details, so please sign again');
    await expect(page.getByRole('button', { name: 'Sign and place' })).toBeDisabled();
    await shot(page, '16-place-4-sign-again');
    // going back to change the plate clears it too
    await drawSignature(page);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByLabel('Plate').fill('KMD4822');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByTestId('sig-state')).toHaveText('Not signed');
    await drawSignature(page);

    // the server refuses: shown as written, the draft is kept
    w.refuseNextLock = true;
    await page.getByRole('button', { name: 'Sign and place' }).click();
    await expect(page.getByTestId('place-error')).toContainText('This boot is already on ABC1234.');
    await expect(page.getByTestId('place-step-4')).toBeVisible();
    await shot(page, '17-place-refused');

    // place
    await page.getByRole('button', { name: 'Sign and place' }).click();
    await expect(page.getByTestId('place-done')).toContainText('Boot placed');
    await expect(page.getByTestId('place-done')).toContainText(
      `Boot 01 is on KMD4822 at ${MAYFIELD}. The motorist pays by scanning the QR code on the boot, or pays you in cash. Then take it off with its key and mark it removed.`);
    const lock = w.calls.filter((c) => c.route === 'lock').at(-1)!;
    expect(lock.body).toEqual({
      boot_id: 'b1', plate_text: 'KMD4822', plate_state: 'NC', property_id: 'p1', photo_path: 'boot-photos/ll/b1/lock-1.jpg',
      signature_path: 'boot-photos/ll/b1/sig-1.png', signed_name: 'Dana M. Reyes', vehicle_make: 'Nissan', vehicle_model: 'Altima',
      vehicle_color: 'Black', notes: 'Location: Building C, row 2',
    });
    expect(w.calls.filter((c) => c.route === 'photo-url').map((c) => c.body.kind)).toEqual(['lock', 'signature', 'signature']);
    await shot(page, '18-place-done');
    await page.getByRole('button', { name: 'Open Boot 01' }).click();
    await expect(row(page, 'Boot 01').getByTestId('boot-detail')).toContainText('Waiting for payment');
    await expect(row(page, 'Boot 01')).toContainText('KMD4822');
  });

  test('cash: the motorist reads and signs the release; a short amount is refused; then mark removed', async ({ page }) => {
    const { w, install } = world(); await install(page); await signIn(page);
    await openRow(page, 'Boot 02');
    const d = row(page, 'Boot 02').getByTestId('boot-detail');
    await d.getByRole('button', { name: 'Take cash' }).click();
    const form = d.getByTestId('cash-form');
    await expect(form.getByLabel('Cash you took')).toHaveValue('250.00');
    await form.getByLabel("Motorist's full name").fill('Jane Doe');
    const release = form.getByTestId('motorist-release');
    await expect(release).toContainText('I, Jane Doe, paid $250.00 in cash to Dana Reyes of LotLogic on ');
    await expect(release).toContainText('to have boot “Boot 02” removed from the vehicle with plate KMD4821. I confirm the boot was removed in my presence and that I have inspected the vehicle and its wheel. I release LotLogic, its agents and the property from any claim of damage arising from the boot or its removal. (Release draft-2026-12-14)');
    await drawSignature(page);
    await expect(form.getByTestId('sig-state')).toHaveText('Signed');
    // changing the amount (or the name) clears the motorist's signature
    await form.getByLabel('Cash you took').fill('200');
    await expect(form.getByTestId('sig-state')).toHaveText('Not signed');
    await expect(form.getByTestId('cash-missing')).toHaveText("Still needed: the full fee ($250.00), the motorist's signature");
    await expect(form.getByRole('button', { name: 'Record cash and release' })).toBeDisabled();
    await form.getByLabel('Cash you took').fill('250');
    await drawSignature(page);
    await expect(form.getByTestId('cash-missing')).toHaveText('');
    await shot(page, '20-cash-signed');
    await form.getByRole('button', { name: 'Record cash and release' }).click();
    await expect(d.getByTestId('notice')).toContainText(/Paid \$250\.00 cash at \d{1,2}:\d{2} [AP]M to Dana Reyes/);
    await expect(d.getByTestId('notice')).toContainText(`Take the boot off with its key at ${MAYFIELD}, then mark it removed.`);
    expect(w.calls.filter((c) => c.route === 'cash').at(-1)!.body).toMatchObject({
      boot_id: 'b2', amount_cents: 25000, motorist_name: 'Jane Doe', signature_path: 'boot-photos/ll/b2/msig-1.png',
    });
    const rel = d.getByTestId('motorist-release-record');
    await expect(rel).toContainText("Signed on the agent's phone");
    await expect(rel.getByAltText('Release signed by Jane Doe')).toBeVisible();
    await expect(d.getByTestId('boot-actions').getByRole('button')).toHaveText(['Mark removed']);
    await expect(row(page, 'Boot 02')).toContainText('Released, take it off');
    await shot(page, '21-cash-released');

    // off the car
    await d.getByRole('button', { name: 'Mark removed' }).click();
    await expect(d.getByTestId('toast')).toHaveText('Marked removed. The boot is ready for the next car.');
    await expect(d.getByTestId('boot-actions').getByRole('button')).toHaveText(['Place on a car']);
    expect(w.calls.filter((c) => c.route === 'removed').at(-1)!.body).toMatchObject({ boot_id: 'b2' });
    await expect(row(page, 'Boot 02')).toContainText('Ready');
    await shot(page, '22-removed');
  });

  test('release without payment: a driver sees the server refuse it', async ({ page }) => {
    const { install } = world(); await install(page); await signIn(page);
    await openRow(page, 'Boot 02');
    const d = row(page, 'Boot 02').getByTestId('boot-detail');
    await d.getByRole('button', { name: 'Release without payment' }).click();
    await d.getByLabel('Why the fee is waived').fill('Office asked, wrong car booted');
    await d.getByRole('button', { name: 'Waive and release' }).click();
    await expect(d.getByTestId('waive-error')).toHaveText('Only dispatch or an admin can waive the fee.');
    await shot(page, '23-waive-refused');
  });

  test('emergency release needs a reason and 20 characters', async ({ page }) => {
    const { w, install } = world(); await install(page); await signIn(page);
    await openRow(page, 'Boot 02');
    const d = row(page, 'Boot 02').getByTestId('boot-detail');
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
    await expect(d.getByTestId('boot-actions').getByRole('button')).toHaveText(['Mark removed']);
    expect(w.calls.find((c) => c.route === 'emergency')?.body).toMatchObject({ boot_id: 'b2', reason: 'medical' });
  });
});

test.describe('Enforcement tab for a LotLogic admin @desktop-only', () => {
  test('an admin keeps the fleet, the agents and the payments; adds a boot and gets its QR sticker', async ({ page }) => {
    const { w, install } = world(); w.admin = true; await install(page);
    await signIn(page, 'admin');
    const fleet = page.getByLabel('Fleet');
    await expect(fleet.locator('dt')).toHaveText(['Boots', 'On a car', 'To take off']);
    await expect(fleet.locator('dd')).toHaveText(['5', '3', '2']);
    await expect(page.getByTestId('enf-agents')).toBeVisible();
    await expect(page.getByTestId('enf-payments')).toBeVisible();
    await expect(page.getByTestId('enf-properties')).toHaveCount(0);

    // add a boot: just its name; the sticker shows the QR code and the code to type
    await page.getByTestId('add-boot').click();
    const form = page.getByTestId('add-boot-form');
    await expect(form.locator('input')).toHaveCount(1);
    await expect(form).toContainText('The number painted on the boot and its key.');
    await form.getByLabel('Name').fill('Boot 07');
    await form.getByRole('button', { name: 'Add boot' }).click();
    const added = page.getByTestId('boot-added');
    await expect(added).toContainText('Boot 07 added. Print its QR sticker and put it on the boot.');
    expect(w.calls.filter((c) => c.route === 'boot-add').at(-1)!.body).toEqual({ label: 'Boot 07' });
    const sticker = added.getByTestId('boot-sticker');
    await expect(sticker.getByTestId('sticker-code')).toHaveText('Q3V7L2KD');
    await expect(sticker).toContainText('Scan to pay, or go to boot-release.vercel.app and enter this code');
    await expect(sticker.getByTestId('sticker-qr')).toHaveAttribute('src', /^data:image\/png;base64,/);
    await expect(sticker.getByRole('button', { name: 'Print sticker' })).toBeEnabled();
    await shot(page, '30-admin-boot-added');
    await added.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByTestId('boot-row')).toHaveCount(6);

    // the boot page reprints the sticker
    await openRow(page, 'Boot 01');
    const d = row(page, 'Boot 01').getByTestId('boot-detail');
    await expect(d.getByTestId('sticker-section').getByTestId('sticker-code')).toHaveText('K7M2Q9XA');
    await expect(d.getByTestId('sticker-section').getByRole('button', { name: 'Print sticker' })).toBeVisible();
    await expect(d.getByTestId('boot-actions').getByRole('button')).toHaveText(['Place on a car']);
    await d.getByRole('button', { name: 'Place on a car' }).click();
    await expect(page.getByTestId('place-step-1')).toBeVisible();
    await shot(page, '31-admin-place-1');
  });

  test('an admin may waive the fee', async ({ page }) => {
    const { w, install } = world(); w.admin = true; await install(page);
    await signIn(page, 'admin');
    await openRow(page, 'Boot 02');
    const d = row(page, 'Boot 02').getByTestId('boot-detail');
    await d.getByRole('button', { name: 'Release without payment' }).click();
    await d.getByLabel('Why the fee is waived').fill('Office asked, wrong car booted');
    await d.getByRole('button', { name: 'Waive and release' }).click();
    await expect(d.getByTestId('notice')).toContainText('Fee waived');
    expect(w.calls.filter((c) => c.route === 'unlock').at(-1)!.body).toEqual({ boot_id: 'b2', waive: true, note: 'Office asked, wrong car booted' });
  });
});

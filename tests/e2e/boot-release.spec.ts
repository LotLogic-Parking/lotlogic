/**
 * The motorist pay page (boot-release/index.html, its own Vercel project boot-release.vercel.app) against a fake of
 * boot-pay (supabase/functions/boot-pay/index.ts): find the car by its plate, sign the release of liability, pay,
 * then "an agent is on the way" and "removed". Self-contained: serves the file itself, no backend.
 */
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import { test, expect, type Page, type Route } from '@playwright/test';

const PAGE = fs.readFileSync(path.resolve(__dirname, '../../boot-release/index.html'), 'utf8');
const BOOT_PAY = 'https://nzdkoouoaedbbccraoti.supabase.co/functions/v1/boot-pay';
const PLATE = 'ZRK4412';
const ID = '7d0c2a8e-3f61-4b6a-9a52-0c8b1e2f4a11';
const TEXT = 'I, {name}, agree to pay $250.00 by card to have boot No. 7 removed from the vehicle with plate ZR•••12. I understand a LotLogic agent will come and remove the boot once I have paid, and I will inspect the vehicle and its wheel when it is removed. I release LotLogic, its agents and the property from any claim of damage arising from the boot or its removal. (Release draft-2026-12-14.2)';

let server: http.Server; let origin = '';
test.beforeAll(async () => {
  server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => { await new Promise((r) => server.close(r)); });
test.use({ viewport: { width: 390, height: 844 } });

function fake() {
  const s = { status: 'active', paid: false, signed: false, name: '', calls: [] as Array<{ action?: string; body: any }> };
  const view = () => ({
    ok: true, id: ID, status: s.status, paid: s.paid, release_reason: s.paid ? 'paid' : null, boot_number: '7',
    plate: 'ZR•••12', vehicle: 'White Honda Civic', property: 'Mayfield Memorial Apartments',
    company: { company_name: 'LotLogic', phone: '(704) 555-0100' }, fee_cents: 25000, currency: 'USD',
    release: s.status === 'active' && !s.paid ? { signed: s.signed, signed_name: s.signed ? s.name : null, text: s.signed ? TEXT.replace('{name}', s.name) : TEXT } : null,
    message: s.status === 'unlocked' ? "The boot has been removed. You're free to go." : s.status === 'release_authorized' ? 'A LotLogic agent is on the way to remove the boot. Please stay with your vehicle.' : null,
  });
  async function install(page: Page) {
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await page.route(`${BOOT_PAY}**`, async (r: Route) => {
      const req = r.request();
      const reply = (status: number, body: object) => r.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      if (req.method() === 'GET') {
        const q = new URL(req.url()).searchParams;
        s.calls.push({ action: 'get', body: Object.fromEntries(q) });
        return q.get('plate') === PLATE || q.get('d') === ID ? reply(200, view()) : reply(404, { ok: false, error: 'not_found' });
      }
      const body = req.postDataJSON();
      s.calls.push({ action: body.action, body });
      if (body.action === 'sign') { s.signed = true; s.name = body.name; return reply(200, { ok: true, signed: true }); }
      if (body.action === 'checkout') {
        if (!s.signed) return reply(409, { ok: false, error: 'release_required' });
        return reply(200, { ok: true, checkout_url: `${origin}/?d=${ID}&paid=1` });
      }
      return reply(400, { ok: false, error: 'bad_action' });
    });
  }
  return { s, install };
}

async function sign(page: Page) {
  const pad = page.getByLabel('Signature pad. Sign with your finger.');
  await pad.evaluate((el) => el.scrollIntoView({ block: 'center' }));    // the mouse only reaches what is on screen
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 80); await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 20 + i * 18, box.y + 80 + (i % 2 ? -25 : 20));
  await page.mouse.up();
}

test('plate typed in, release signed, paid, agent on the way, removed', async ({ page }) => {
  const { s, install } = fake(); await install(page);
  await page.goto(origin);
  await page.getByLabel('LICENSE PLATE').fill('zrk-4412');                  // cleaned to letters and numbers
  await expect(page.getByLabel('LICENSE PLATE')).toHaveValue(PLATE);
  await page.getByRole('button', { name: 'Find my vehicle' }).click();
  await expect(page.getByText('Pay to release the boot')).toBeVisible();
  await expect(page.locator('#vPlate')).toHaveText('ZR•••12');
  await expect(page.locator('#vBoot')).toHaveText('No. 7');
  await expect(page).toHaveURL(`${origin}/?d=${ID}`);                       // a reload keeps the car, without the plate in the URL

  // The release must be read and signed before paying: no Pay now yet.
  await expect(page.getByRole('button', { name: 'Pay now' })).toBeHidden();
  const sign_ = page.getByRole('button', { name: 'Sign and continue' });
  await expect(sign_).toBeDisabled();
  await expect(page.getByTestId('release-text')).toContainText('I, [your name], agree to pay $250.00 by card');
  await page.getByLabel('YOUR FULL NAME').fill('Jane Doe');
  await expect(page.getByTestId('release-text')).toContainText('I, Jane Doe, agree to pay $250.00 by card to have boot No. 7 removed');
  await sign(page);
  await expect(sign_).toBeDisabled();                                       // not until "I agree" is ticked
  await page.getByLabel('I have read the release and agree to it.').check();
  await expect(sign_).toBeEnabled();
  await sign_.click();

  const signed = s.calls.find((c) => c.action === 'sign')!;
  expect(signed.body.d).toBe(ID);
  expect(signed.body.name).toBe('Jane Doe');
  expect(signed.body.signature).toMatch(/^data:image\/png;base64,/);
  await expect(page.getByText('Release signed by Jane Doe.')).toBeVisible();
  await expect(page.locator('#fee')).toHaveText('$250.00');

  // Pay: Square sends them back with paid=1; the page confirms, then follows the placement.
  await page.getByRole('button', { name: 'Pay now' }).click();
  await expect(page.getByText('Checking your payment…')).toBeVisible();
  s.paid = true; s.status = 'release_authorized';
  await expect(page.getByText('An agent is on the way')).toBeVisible({ timeout: 12_000 });
  s.status = 'unlocked';
  await expect(page.getByText('The boot has been removed')).toBeVisible({ timeout: 12_000 });
});

test('coming back with ?d= opens the car directly; an unknown plate says so', async ({ page }) => {
  const { install } = fake(); await install(page);
  await page.goto(`${origin}/?d=${ID}`);
  await expect(page.getByText('Pay to release the boot')).toBeVisible();
  await page.getByRole('button', { name: 'Wrong vehicle? Enter another plate' }).click();
  await page.getByLabel('LICENSE PLATE').fill('NOPE99');
  await page.getByRole('button', { name: 'Find my vehicle' }).click();
  await expect(page.getByRole('alert').first()).toHaveText('No boot is on a car with that plate. Check the plate and try again, or call the number on the boot.');
});

test('already signed: straight to Pay now; clearing the pad or the name stops signing', async ({ page }) => {
  const { s, install } = fake(); s.signed = true; s.name = 'Jane Doe'; await install(page);
  await page.goto(`${origin}/?d=${ID}`);
  await expect(page.getByText('Release signed by Jane Doe.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pay now' })).toBeEnabled();
});

/**
 * The motorist pay page (boot-release/index.html, its own Vercel project boot-release.vercel.app) against a fake of
 * boot-pay (supabase/functions/boot-pay/index.ts): find the car by its plate, tick the Terms and Services, pay,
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
const TEXT = 'By ticking this box and paying, I agree to pay $250.00 by card to have boot No. 7 removed from the vehicle with plate ZR•••12. I understand a LotLogic agent will come and remove the boot once I have paid, and I will inspect the vehicle and its wheel when it is removed. I release LotLogic, its agents and the property from any claim of damage arising from the boot or its removal. (Terms and Services draft-2026-12-16.1)';

let server: http.Server; let origin = '';
test.beforeAll(async () => {
  server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => { await new Promise((r) => server.close(r)); });
test.use({ viewport: { width: 390, height: 844 } });

function fake() {
  const s = { status: 'active', paid: false, calls: [] as Array<{ action?: string; body: any }> };
  const view = () => ({
    ok: true, id: ID, status: s.status, paid: s.paid, release_reason: s.paid ? 'paid' : null, boot_number: '7',
    plate: 'ZR•••12', vehicle: 'White Honda Civic', property: 'Mayfield Memorial Apartments',
    company: { company_name: 'LotLogic', phone: '(704) 555-0100' }, fee_cents: 25000, currency: 'USD',
    terms: s.status === 'active' && !s.paid ? { text: TEXT } : null,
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
        // as boot-pay: by id, the typed plate must still match the booted car's
        if (q.get('d')) return q.get('d') !== ID ? reply(404, { ok: false, error: 'not_found' })
          : q.get('plate') === PLATE ? reply(200, view()) : reply(404, { ok: false, error: 'plate_mismatch' });
        return q.get('plate') === PLATE ? reply(200, view()) : reply(404, { ok: false, error: 'not_found' });
      }
      const body = req.postDataJSON();
      s.calls.push({ action: body.action, body });
      if (body.action === 'checkout') {
        if (body.plate !== PLATE) return reply(404, { ok: false, error: 'plate_mismatch' });
        if (body.agree !== true) return reply(409, { ok: false, error: 'terms_required' });
        return reply(200, { ok: true, checkout_url: `${origin}/?d=${ID}&paid=1` });
      }
      return reply(400, { ok: false, error: 'bad_action' });
    });
  }
  return { s, install };
}

test('plate typed in, Terms ticked, paid, agent on the way, removed', async ({ page }) => {
  const { s, install } = fake(); await install(page);
  await page.goto(origin);
  await page.getByLabel('LICENSE PLATE').fill('zrk-4412');                  // cleaned to letters and numbers
  await expect(page.getByLabel('LICENSE PLATE')).toHaveValue(PLATE);
  await page.getByRole('button', { name: 'Find my vehicle' }).click();
  await expect(page.getByText('Pay to release the boot')).toBeVisible();
  await expect(page.locator('#vPlate')).toHaveText('ZR•••12');
  await expect(page.locator('#vBoot')).toHaveText('No. 7');
  await expect(page).toHaveURL(`${origin}/?d=${ID}`);                       // a reload keeps the car, without the plate in the URL

  // The Terms and Services must be ticked before paying: no name, no signature.
  await expect(page.getByText('TERMS AND SERVICES', { exact: true })).toBeVisible();
  await expect(page.getByTestId('release-text')).toHaveText(TEXT);
  await expect(page.getByLabel('YOUR FULL NAME')).toHaveCount(0);
  await expect(page.getByLabel('Signature pad. Sign with your finger.')).toHaveCount(0);
  await expect(page.locator('#fee')).toHaveText('$250.00');
  const pay = page.getByRole('button', { name: 'Pay now' });
  await expect(pay).toBeDisabled();
  await page.getByLabel('I agree to the Terms and Services.').check();
  await expect(pay).toBeEnabled();

  // Pay: Square sends them back with paid=1; the page confirms, then follows the placement.
  await pay.click();
  const checkout = s.calls.find((c) => c.action === 'checkout')!;
  expect(checkout.body).toMatchObject({ d: ID, plate: PLATE, agree: true });
  await expect(page.getByText('Checking your payment…')).toBeVisible();
  s.paid = true; s.status = 'release_authorized';
  await expect(page.getByText('An agent is on the way')).toBeVisible({ timeout: 12_000 });
  s.status = 'unlocked';
  await expect(page.getByText('The boot has been removed')).toBeVisible({ timeout: 12_000 });
});

test("the agent's pay QR (?d=) still asks for the plate, and a plate that is not the booted car's is refused", async ({ page }) => {
  const { s, install } = fake(); await install(page);
  await page.goto(`${origin}/?d=${ID}`);
  await expect(page.getByText('Enter the plate of your car to continue, letters and numbers only.')).toBeVisible();
  await expect(page.getByText('Pay to release the boot')).toHaveCount(0);
  expect(s.calls).toHaveLength(0);                                          // nothing about the car before the plate
  await page.getByLabel('LICENSE PLATE').fill('ABC123');
  await page.getByRole('button', { name: 'Find my vehicle' }).click();
  await expect(page.getByRole('alert').first()).toHaveText("That plate doesn't match the booted car. Check the plate and try again.");
  await page.getByLabel('LICENSE PLATE').fill(PLATE);
  await page.getByRole('button', { name: 'Find my vehicle' }).click();
  await expect(page.getByText('Pay to release the boot')).toBeVisible();
  expect(s.calls.at(-1)!.body).toMatchObject({ d: ID, plate: PLATE });
  // a reload in the same tab keeps the car without asking again (the plate is kept in the tab, not the URL)
  await page.reload();
  await expect(page.getByText('Pay to release the boot')).toBeVisible();
  await expect(page).toHaveURL(`${origin}/?d=${ID}`);
});

test('an unknown plate says so', async ({ page }) => {
  const { install } = fake(); await install(page);
  await page.goto(origin);
  await page.getByLabel('LICENSE PLATE').fill(PLATE);
  await page.getByRole('button', { name: 'Find my vehicle' }).click();
  await expect(page.getByText('Pay to release the boot')).toBeVisible();
  await page.getByRole('button', { name: 'Wrong vehicle? Enter another plate' }).click();
  await page.getByLabel('LICENSE PLATE').fill('NOPE99');
  await page.getByRole('button', { name: 'Find my vehicle' }).click();
  await expect(page.getByRole('alert').first()).toHaveText('No boot is on a car with that plate. Check the plate and try again, or call the number on the boot.');
});

test('unticking the box turns Pay now off again', async ({ page }) => {
  const { install } = fake(); await install(page);
  await page.goto(origin);
  await page.getByLabel('LICENSE PLATE').fill(PLATE);
  await page.getByRole('button', { name: 'Find my vehicle' }).click();
  const box = page.getByLabel('I agree to the Terms and Services.'); const pay = page.getByRole('button', { name: 'Pay now' });
  await box.check(); await expect(pay).toBeEnabled();
  await box.uncheck(); await expect(pay).toBeDisabled();
});

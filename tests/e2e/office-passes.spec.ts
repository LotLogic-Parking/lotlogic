/**
 * The office's full control over a parking pass (owner, 2026-12-03: "the office should have complete
 * control over a pass adding removing anything else, adding another vehicle to a resident pass").
 *
 * Self-contained like office-day.spec.ts: builds and serves THIS branch's frontend and answers every
 * call from the mock world (tests/fixtures/dashboardWorld.ts, Mayfield Memorial at 2:30 PM on Nov 16,
 * the office's admin signed in). The new routes (lotlogic-backend routers/office_passes.py) are
 * answered by the world's own handlers: give a Resident or Visitor pass, edit, add another vehicle
 * (with the unit's limit and the override), remove (the void route) and restore.
 */
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { buildAndServeFrontend } from '../fixtures/buildAndServeFrontend';
import { DESKTOP, NOW, PHONE, WORLD_USE, enter, problems, settle, shoot, type World } from '../fixtures/dashboardWorld';

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const HOUR = 3_600_000;

let server: Awaited<ReturnType<typeof buildAndServeFrontend>>;
test.beforeAll(async () => { server = await buildAndServeFrontend(FRONTEND_DIR); });
test.afterAll(async () => { await server.close(); });
test.use(WORLD_USE);

const switchButton = (page: Page, name: RegExp) => page.getByRole('group', { name: 'Show' }).getByRole('button', { name });
const acts = (page: Page) => page.getByTestId('car-panel').getByRole('region', { name: 'What you can do' });
const writes = (world: World, method: string, re: RegExp) => world.calls.filter((c) => c.method === method && re.test(c.path));

function expectClean(world: World, allow: Array<RegExp | string> = []) {
  expect(problems(world, allow)).toEqual({ unhandled: [], consoleErrors: [] });
}

async function officeRules(page: Page) {
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(/\b(visitor|guest|resident)s?\s+pass(es)?\b/i);   // only "parking pass"
  expect(text).not.toMatch(/\b(permanent|temporary)\b/i);
}

async function openToday(page: Page, world: World, plate: string) {
  await expect(page.getByTestId('today-day')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('today-day').getByTestId('day-card').filter({ hasText: plate }).click();
  await expect(page.getByTestId('car-panel').locator('.od-panel-plate')).toHaveText(plate);
}

async function openOnProperty(page: Page, plate: string) {
  await switchButton(page, /^On Property/).click();
  const here = page.getByTestId('office-on-property');
  await expect(here).toBeVisible();
  await here.getByTestId('stay-row').filter({ hasText: plate }).first().click();
  await expect(page.getByTestId('car-panel').locator('.od-panel-plate')).toHaveText(plate);
}

test.describe('Office › full control over a parking pass @desktop-only', () => {
  test.use({ viewport: DESKTOP });

  test('give: a car with no parking pass gets a Visitor parking pass from its panel, pre-filled with its plate', async ({ page }) => {
    const world = await enter(page, server.origin, 'officeCameras');
    await openToday(page, world, 'HBT2290');
    await acts(page).getByRole('button', { name: /^Give a parking pass/ }).click();
    const sheet = page.getByTestId('give-pass-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel('Plate', { exact: true })).toHaveValue('HBT2290');
    await expect(sheet.getByRole('button', { name: 'Visitor', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await officeRules(page);

    // Nothing filled: the sheet says what is missing and sends nothing.
    await sheet.getByRole('button', { name: 'Give parking pass' }).click();
    await expect(sheet).toContainText('Choose the car’s color.');
    await expect(sheet).toContainText('Enter a name.');
    expect(writes(world, 'POST', /^\/apartment\/passes\/guest$/)).toHaveLength(0);

    await sheet.getByRole('button', { name: 'White', exact: true }).click();
    await sheet.getByLabel('Make', { exact: true }).fill('Ford');
    await sheet.getByLabel('Model', { exact: true }).fill('Transit');
    await sheet.getByLabel('Visitor’s name').fill('Sam Rivera');
    await sheet.getByLabel('Visiting unit').fill('B-108');
    await sheet.getByRole('button', { name: '1 week', exact: true }).click();
    await shoot(page, 'office-pass-give', { world, fullPage: false });
    const { violations } = await new AxeBuilder({ page }).include('[data-testid="give-pass-sheet"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
    const presenceBefore = world.calls.filter((c) => c.path === '/apartment/passes/presence').length;
    await sheet.getByRole('button', { name: 'Give parking pass' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(acts(page).getByRole('status')).toHaveText('HBT2290 has a parking pass until Mon Nov 23, 2:30 PM, visiting Unit B-108.');

    const [give] = writes(world, 'POST', /^\/apartment\/passes\/guest$/);
    expect(give.body).toMatchObject({ plate_text: 'HBT2290', visitor_name: 'Sam Rivera', host_unit: 'B-108', vehicle_color: 'white', vehicle_make: 'Ford', vehicle_model: 'Transit', hours: 168 });
    expect(give.body.override_unit_limit).toBeUndefined();
    // The day is read again after the change: the car now shows its parking pass.
    await expect.poll(() => world.calls.filter((c) => c.path === '/apartment/passes/presence').length).toBeGreaterThan(presenceBefore);
    await expect(page.getByTestId('car-panel').locator('.od-who')).toContainText('Parking pass');
    expectClean(world);
  });

  test('edit: a Visitor\'s parking pass runs longer than 72 hours, and only what changed is sent', async ({ page }) => {
    const world = await enter(page, server.origin, 'officeCameras');
    await openToday(page, world, 'VIS6012');
    await acts(page).getByRole('button', { name: /^Edit the parking pass/ }).click();
    const sheet = page.getByTestId('edit-pass-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('Visitor · VIS6012 · Unit C-115 · Elena Santos');
    await expect(sheet.getByLabel('Visitor’s name')).toHaveValue('Elena Santos');
    // Saving with nothing changed sends nothing.
    await sheet.getByRole('button', { name: 'Save changes' }).click();
    await expect(sheet).toContainText('Nothing changed yet.');
    expect(writes(world, 'PATCH', /^\/apartment\/passes\//)).toHaveLength(0);

    await sheet.getByRole('button', { name: '30 days', exact: true }).click();
    await sheet.getByLabel('Phone (optional)').fill('(704) 555-0199');
    await sheet.getByRole('button', { name: 'Save changes' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(acts(page).getByRole('status')).toHaveText('Saved. VIS6012’s parking pass is up to date.');
    const [edit] = writes(world, 'PATCH', /^\/apartment\/passes\/guest\//);
    expect(edit.body).toEqual({ valid_until: new Date(NOW.getTime() + 720 * HOUR).toISOString(), phone: '(704) 555-0199' });
    expectClean(world);
  });

  test('add another vehicle: the unit\'s count first, then the limit asked plainly and the override only on yes', async ({ page }) => {
    const world = await enter(page, server.origin, 'officeCameras');
    await expect(page.getByTestId('today-day')).toBeVisible({ timeout: 30_000 });
    await openOnProperty(page, 'MMA1021');
    await expect(acts(page).getByRole('button', { name: /^Remove from the unit/ })).toBeVisible();

    const addCar = async (plate: string, color: string, make: string, model: string) => {
      await acts(page).getByRole('button', { name: /^Add another vehicle/ }).click();
      const sheet = page.getByTestId('add-vehicle-sheet');
      await expect(sheet).toBeVisible();
      await expect(sheet).toContainText('Unit A-104 · Keisha Monroe');
      await sheet.getByLabel('Plate', { exact: true }).fill(plate);
      await sheet.getByRole('button', { name: color, exact: true }).click();
      await sheet.getByLabel('Make', { exact: true }).fill(make);
      await sheet.getByLabel('Model', { exact: true }).fill(model);
      return sheet;
    };

    // The first extra car fits (the limit is 2).
    let sheet = await addCar('NEW1001', 'White', 'Toyota', 'RAV4');
    await expect(sheet.getByTestId('unit-now')).toHaveText('Unit A-104 has 1 of 2 vehicles.');
    await sheet.getByRole('button', { name: 'Add vehicle' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(acts(page).getByRole('status')).toHaveText('NEW1001 added to Unit A-104.');

    // The second goes over: the sheet says so before, the server refuses, the office is asked.
    sheet = await addCar('NEW1002', 'Red', 'Mazda', 'CX-30');
    await expect(sheet.getByTestId('unit-now')).toHaveText('Unit A-104 has 2 of 2 vehicles. This one will go over its limit.');
    await sheet.getByRole('button', { name: 'Add vehicle' }).click();
    const ask = sheet.getByTestId('unit-limit-ask');
    await expect(ask).toContainText('Unit A-104 already has 2 of 2 vehicles. Add this one anyway?');
    await shoot(page, 'office-pass-unit-limit', { world, fullPage: false });
    const sent = () => writes(world, 'POST', /^\/apartment\/passes\/resident\/[^/]+\/vehicles$/);
    expect(sent()).toHaveLength(2);
    expect(sent()[1].body.override_unit_limit).toBeUndefined();
    // Go back keeps the sheet and sends nothing more.
    await ask.getByRole('button', { name: 'Go back' }).click();
    await expect(ask).toHaveCount(0);
    expect(sent()).toHaveLength(2);
    await sheet.getByRole('button', { name: 'Add vehicle' }).click();
    await sheet.getByTestId('unit-limit-ask').getByRole('button', { name: 'Add anyway' }).click();
    await expect(sheet).toHaveCount(0);
    expect(sent()).toHaveLength(4);
    expect(sent()[3].body).toMatchObject({ plate_text: 'NEW1002', vehicle_color: 'red', override_unit_limit: true });
    await expect(acts(page).getByRole('status')).toHaveText('NEW1002 added to Unit A-104. Unit A-104 now has 3 vehicles; its limit is 2.');
    // The new rows carry the source pass's holder, unit and contact.
    const added = world.residents.find((r) => r.plate_text === 'NEW1002')!;
    expect([added.unit_number, added.holder_name, added.status]).toEqual(['A-104', 'Keisha Monroe', 'approved']);
    await officeRules(page);
    expectClean(world, [/status of 409/]);   // the two refusals the office was asked about
  });

  test('Registrations: find any pass by name, give a Resident parking pass, remove one (asked once) and restore it', async ({ page }) => {
    const world = await enter(page, server.origin, 'officeCameras');
    await openOnProperty(page, 'MMA1021');
    await acts(page).getByRole('button', { name: /^See registration/ }).click();
    await page.getByTestId('car-panel').getByRole('button', { name: 'Open in Registrations' }).click();
    const search = page.getByRole('searchbox', { name: 'Search by plate, unit or name' });
    await expect(search).toHaveValue('MMA1021', { timeout: 30_000 });

    // Find by name: a resident who is not on the lot right now.
    await search.fill('shanice');
    const list = page.locator('.pq-list');
    await expect(list.locator('.pq-row, li').filter({ hasText: 'PWK7742' }).first()).toBeVisible();
    await search.fill('Keisha');
    const row = list.locator('li').filter({ hasText: 'MMA1021' }).first();
    await expect(row).toBeVisible();

    // Remove: one confirm that says it can be restored.
    await row.getByRole('button', { name: 'More actions for MMA1021' }).click();
    await expect(row.getByRole('button', { name: 'Edit…' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Add another vehicle…' })).toBeVisible();
    await row.getByRole('button', { name: 'Remove…' }).click();
    const confirm = page.getByRole('dialog', { name: 'Remove this parking pass?' });
    await expect(confirm).toContainText('You can restore it later from History.');
    await confirm.getByRole('button', { name: 'Remove pass' }).click();
    await expect(confirm).toHaveCount(0);
    await expect.poll(() => world.residents.find((r) => r.plate_text === 'MMA1021')!.status).toBe('void');
    expect(writes(world, 'POST', /\/void$/)).toHaveLength(1);

    // Restore it from History.
    await page.getByRole('group', { name: 'Show requests' }).getByRole('button', { name: /^History/ }).click();
    const gone = list.locator('li').filter({ hasText: 'MMA1021' }).first();
    await gone.getByRole('button', { name: 'More actions for MMA1021' }).click();
    await gone.getByRole('button', { name: 'Restore…' }).click();
    const restore = page.getByTestId('restore-pass-sheet');
    await expect(restore).toContainText('The car gets its parking pass back, approved, as it was before.');
    await restore.getByRole('button', { name: 'Restore parking pass' }).click();
    await expect(restore).toHaveCount(0);
    await expect(page.getByText('MMA1021 has its parking pass back.').first()).toBeVisible();
    expect(world.residents.find((r) => r.plate_text === 'MMA1021')!.status).toBe('approved');
    // A restored pass is shown where it now lives: Approved, searched by its plate.
    await expect(search).toHaveValue('MMA1021');
    await expect(page.getByRole('group', { name: 'Show requests' }).getByRole('button', { name: /^Approved/ })).toHaveAttribute('aria-pressed', 'true');

    // Give a Resident parking pass from the head of the list.
    await page.getByRole('button', { name: 'Give a parking pass' }).click();
    const give = page.getByTestId('give-pass-sheet');
    await give.getByRole('button', { name: 'Resident', exact: true }).click();
    await give.getByLabel('Plate', { exact: true }).fill('RES 5000');
    await give.getByRole('button', { name: 'Silver', exact: true }).click();
    await give.getByLabel('Make', { exact: true }).fill('Honda');
    await give.getByLabel('Model', { exact: true }).fill('Pilot');
    await give.getByLabel('Name', { exact: true }).fill('Avery Stone');
    await give.getByLabel('Unit', { exact: true }).fill('D-210');
    await give.getByRole('button', { name: 'Give parking pass' }).click();
    await expect(give).toHaveCount(0);
    await expect(page.getByText('RES5000 has a parking pass for Unit D-210.').first()).toBeVisible();
    await expect(search).toHaveValue('RES5000');
    await expect(list.locator('li').filter({ hasText: 'RES5000' }).first()).toBeVisible();
    const [made] = writes(world, 'POST', /^\/apartment\/passes\/resident$/);
    expect(made.body).toMatchObject({ plate_text: 'RES5000', holder_name: 'Avery Stone', unit_number: 'D-210', vehicle_color: 'silver' });
    await settle(page, world);
    expectClean(world);
  });
});

test.describe('Office › full control over a parking pass, phone', () => {
  test.use({ viewport: PHONE });

  test('a hold becomes a Resident parking pass from its card, filled in from the hold, and the hold is removed', async ({ page }) => {
    const world = await enter(page, server.origin, 'office');
    await page.getByRole('button', { name: /^2 open requests/ }).click({ timeout: 30_000 });
    const make = page.getByRole('button', { name: 'Make it a parking pass' });
    await expect(make).toHaveCount(1);                                         // holds only: the tow request has none
    await make.click();
    const sheet = page.getByTestId('give-pass-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel('Plate', { exact: true })).toHaveValue('RNT4410');
    await expect(sheet.getByRole('button', { name: 'Resident', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(sheet.getByLabel('Make', { exact: true })).toHaveValue('Ford');
    await expect(sheet.getByLabel('Model', { exact: true })).toHaveValue('E-450');
    await sheet.getByLabel('Name', { exact: true }).fill('Jordan Lee');
    await sheet.getByLabel('Unit', { exact: true }).fill('305');
    await shoot(page, 'office-hold-to-pass', { world, fullPage: false });
    await sheet.getByRole('button', { name: 'Give parking pass' }).click();
    await expect(sheet).toHaveCount(0);

    const [made] = writes(world, 'POST', /^\/apartment\/passes\/resident$/);
    expect(made.body).toMatchObject({ plate_text: 'RNT4410', holder_name: 'Jordan Lee', unit_number: '305', vehicle_make: 'Ford', vehicle_model: 'E-450', vehicle_color: 'white' });
    await expect.poll(() => writes(world, 'POST', /^\/apartment\/requests\/[^/]+\/remove$/).length).toBe(1);
    await expect(page.getByRole('button', { name: 'Make it a parking pass' })).toHaveCount(0);
    expectClean(world);
  });

  test('the give sheet fills the phone screen with no sideways scroll', async ({ page }) => {
    const world = await enter(page, server.origin, 'officeCameras');
    await expect(page.getByTestId('today-day')).toBeVisible({ timeout: 30_000 });
    await switchButton(page, /^On Property/).click();
    await page.getByTestId('stay-row').filter({ hasText: 'KMD4821' }).first().click();
    const carSheet = page.getByTestId('car-sheet');
    await expect(carSheet).toBeVisible();
    await carSheet.getByRole('button', { name: /^Give a parking pass/ }).click();
    const sheet = page.getByTestId('give-pass-sheet');
    await expect(sheet).toBeVisible();
    const box = await sheet.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(PHONE.width - 1);
    expect(box!.height).toBeGreaterThanOrEqual(PHONE.height - 60);
    await shoot(page, 'office-pass-give', { world, fullPage: false });
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(sideways).toBe(false);
    // Escape closes the give sheet and leaves the car sheet open behind it.
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(carSheet).toBeVisible();
    expectClean(world);
  });
});

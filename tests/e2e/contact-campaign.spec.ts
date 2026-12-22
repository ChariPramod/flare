import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { fixtureUrl, webUrl } from './origins';

const headers = { Origin: webUrl };
async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Work email', { exact: true }).fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/home$/);
}
async function openImport(page: Page) {
  await page.goto('/audience/contacts');
  await page.getByRole('button', { name: 'Import contacts', exact: true }).click();
  return page.getByRole('dialog', { name: 'Import contacts', exact: true });
}
async function upload(page: Page, name: string, text: string, mimeType = 'text/plain') {
  const dialog = page.getByRole('dialog', { name: 'Import contacts', exact: true });
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name, mimeType, buffer: Buffer.from(text) });
  await expect(dialog.getByText(name, { exact: true })).toBeVisible();
}
const next = (page: Page) =>
  page
    .getByRole('dialog', { name: 'Import contacts', exact: true })
    .getByRole('button', { name: 'Continue', exact: true })
    .click();
async function mapColumn(page: Page, header: string, field: string) {
  await page.getByRole('combobox', { name: `Map ${header}`, exact: true }).click();
  await page.getByRole('option', { name: field, exact: true }).click();
}
async function createContact(page: Page, email: string, extra: Record<string, unknown> = {}) {
  const response = await page.request.post('/api/contacts', { headers, data: { email, ...extra } });
  expect(response.ok()).toBe(true);
}
async function scheduleLater(page: Page) {
  const delivery = page.getByRole('region', { name: 'Delivery', exact: true });
  await delivery.getByRole('radio', { name: 'Schedule', exact: true }).click();
  await delivery.getByRole('button', { name: /^Send date and time/ }).click();
  await page.keyboard.press('PageDown');
  await page.keyboard.press('Enter');
  await delivery.getByRole('spinbutton', { name: 'Hours', exact: true }).fill('09');
  await delivery.getByRole('spinbutton', { name: 'Minutes', exact: true }).fill('30');
  await delivery.getByRole('button', { name: 'Review schedule', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Schedule this campaign?' })
    .getByRole('button', { name: 'Schedule campaign', exact: true })
    .click();
}
const openComposer = (page: Page) =>
  page
    .getByRole('main')
    .getByRole('link', { name: /^(New|Write a) campaign$/ })
    .first()
    .click();
const saveDraft = (page: Page) =>
  page.getByRole('button', { name: 'Save draft', exact: true }).click();
async function writeCampaign(page: Page, name = 'Product news') {
  await page.getByLabel('Campaign name', { exact: true }).fill(name);
  await page.getByLabel('From address', { exact: true }).fill('news@example.test');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'Write HTML instead', exact: true }).click();
  await page.getByLabel('Email subject', { exact: true }).fill('Hello {{first_name}}');
  await page
    .getByLabel('Email HTML', { exact: true })
    .fill(
      '<h1>Hello {{first_name}}</h1><p>A useful update.</p><a href="{{{FLARE_UNSUBSCRIBE_URL}}}">Unsubscribe</a>',
    );
}

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

test('reviews multi-format imports, preserves opt-outs and creates a campaign for exactly the imported list', async ({
  page,
}) => {
  await login(page);
  await createContact(page, 'opted-out@example.test', {
    unsubscribed: true,
    first_name: 'Existing',
  });
  await createContact(page, 'outside-list@example.test');
  const dialog = await openImport(page);
  await upload(
    page,
    'invalid.json',
    JSON.stringify([{ email: 'not-an-address', first_name: 'Invalid' }]),
    'application/json',
  );
  await next(page);
  await next(page);
  await dialog.getByRole('button', { name: 'Review import', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Correct the file');
  await dialog.getByRole('button', { name: 'Import contacts', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Review before importing' })).toBeVisible();
  expect((await (await page.request.get('/api/contacts')).json()).data).toHaveLength(2);
  await dialog
    .getByRole('region', { name: 'Import review' })
    .getByRole('button', { name: 'Edit file', exact: true })
    .click();
  await upload(
    page,
    'Product subscribers.tsv',
    'Email\tFirst Name\tUnsubscribed\nopted-out@example.test\tExisting\tfalse\nnew@example.test\tNew\tfalse\nNEW@example.test\tNewest\tfalse',
  );
  await next(page);
  await next(page);
  await dialog.getByRole('button', { name: 'Review import', exact: true }).click();
  await expect(dialog.getByRole('region', { name: 'Import review' })).toContainText(
    'To import2Already here1Duplicate rows1',
  );
  await dialog.getByRole('button', { name: 'Import contacts', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Contacts are ready' })).toBeVisible();
  await expect(dialog).toContainText('2 contacts saved');
  const listId = new URL(
    (await dialog
      .getByRole('link', { name: 'Create campaign', exact: true })
      .getAttribute('href')) ?? '',
    webUrl,
  ).searchParams.get('list_id');
  expect(listId).toBeTruthy();
  const imported = await (await page.request.get(`/api/contacts?list_id=${listId}`)).json();
  expect(imported.data).toHaveLength(2);
  expect(
    imported.data.find((contact: { email: string }) => contact.email === 'opted-out@example.test')
      .unsubscribed,
  ).toBe(true);
  await dialog.getByRole('link', { name: 'Create campaign', exact: true }).click();
  const composer = page.getByRole('region', { name: 'New campaign', exact: true });
  const lists = await (await page.request.get('/api/contact-lists')).json();
  await expect(composer.getByLabel('Target contact list')).toHaveValue(
    lists.find((list: { id: string }) => list.id === listId).name,
  );
  await writeCampaign(page);
  await composer.getByRole('button', { name: 'Preview email', exact: true }).click();
  await expect(
    page
      .frameLocator('iframe[title="Campaign email preview"]')
      .getByRole('heading', { name: 'Hello Alex' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await composer.getByRole('button', { name: 'Save campaign draft', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Product news', exact: true })).toBeVisible();
  const review = page.getByRole('region', { name: 'Campaign audience' });
  await expect(review).toContainText('1 unsubscribed');
  await expect(review).toContainText('new@example.test');
  await expect(review).not.toContainText('outside-list@example.test');
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Draft');
  await page.getByRole('button', { name: 'Review and send now', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('1 person gets this email');
  // Opening review is not sending; the explicit confirmation remains necessary.
  await page.getByRole('button', { name: 'Keep it', exact: true }).click();
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Draft');
  await scheduleLater(page);
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Scheduled');
});

test('import failure retains file, mapping and list choices for retry at a mobile width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  const dialog = await openImport(page);
  await upload(page, 'People.csv', 'Address,Given\nperson@example.test,Person', 'text/csv');
  await next(page);
  await mapColumn(page, 'Address', 'Email');
  await mapColumn(page, 'Given', 'First name');
  await next(page);
  await dialog.getByLabel('List name', { exact: true }).fill('Launch group');
  await dialog.getByRole('button', { name: 'Review import', exact: true }).click();
  let fail = true;
  await page.route('**/api/contacts/import', (route) =>
    fail
      ? route.fulfill({ status: 503, json: { message: 'Import temporarily unavailable' } })
      : route.continue(),
  );
  await dialog.getByRole('button', { name: 'Import contacts', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Import temporarily unavailable');
  const review = dialog.getByRole('region', { name: 'Import review' });
  const retained = async () => {
    await expect(review).toContainText('People.csv');
    await expect(review).toContainText('Launch group');
    await review.getByRole('button', { name: 'Edit columns', exact: true }).click();
    await expect(dialog.getByRole('combobox', { name: 'Map Address' })).toHaveText('Email');
    await expect(dialog.getByRole('combobox', { name: 'Map Given' })).toHaveText('First name');
    await next(page);
    await expect(dialog.getByLabel('List name')).toHaveValue('Launch group');
    await dialog.getByRole('button', { name: 'Review import', exact: true }).click();
  };
  await retained();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Import contacts', exact: true }).click();
  await expect(dialog.getByText('We kept your unfinished import')).toBeVisible();
  await retained();
  fail = false;
  await dialog.getByRole('button', { name: 'Import contacts', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Contacts are ready' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
});

test('campaign retry after a lost response reuses its intent across closing and reopening the editor', async ({
  page,
}) => {
  await login(page);
  await createContact(page, 'reader@example.test');
  await page.goto('/broadcasts');
  await openComposer(page);
  await writeCampaign(page, 'One campaign only');
  let lost = true;
  const keys: (string | undefined)[] = [];
  await page.route('**/api/broadcasts', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    keys.push(route.request().headers()['idempotency-key']);
    if (!lost) return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.fulfill({ status: 503, json: { message: 'The response was interrupted' } });
  });
  await saveDraft(page);
  await expect(
    page.getByRole('main').getByRole('alert').filter({ hasText: 'response was interrupted' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await openComposer(page);
  await expect(page.getByLabel('Campaign name', { exact: true })).toHaveValue('One campaign only');
  lost = false;
  await saveDraft(page);
  await expect(page.getByRole('heading', { name: 'One campaign only', exact: true })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(await (await page.request.get('/api/broadcasts')).json()).toHaveLength(1);
  await page.getByRole('button', { name: 'Edit draft', exact: true }).click();
  await page.getByRole('button', { name: 'Edit email', exact: true }).click();
  await page.getByRole('radio', { name: 'Write email', exact: true }).click();
  await page.getByLabel('Email subject', { exact: true }).fill('New subject preserved');
  await page.getByRole('radio', { name: 'Use saved template', exact: true }).click();
  await page.getByRole('radio', { name: 'Write email', exact: true }).click();
  await expect(page.getByLabel('Email subject', { exact: true })).toHaveValue(
    'New subject preserved',
  );
  await saveDraft(page);
  await expect(page.getByRole('region', { name: 'Campaign audience' })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Edit draft', exact: true }).click();
  await page.getByRole('button', { name: 'Edit email', exact: true }).click();
  await page.getByRole('radio', { name: 'Write email', exact: true }).click();
  await expect(page.getByLabel('Email subject', { exact: true })).toHaveValue(
    'New subject preserved',
  );
});

test('Excel import previews the chosen worksheet and imports only that sheet', async ({ page }) => {
  const { Workbook } = createRequire(`${process.cwd()}/packages/platform/package.json`)(
    'exceljs',
  ) as {
    Workbook: new () => {
      addWorksheet: (name: string) => { addRows: (rows: string[][]) => void };
      xlsx: { writeBuffer: () => Promise<ArrayBuffer> };
    };
  };
  const book = new Workbook();
  book.addWorksheet('Notes').addRows([['Note'], ['Use the Customers worksheet']]);
  book.addWorksheet('Customers').addRows([
    ['Email', 'First Name'],
    ['excel@example.test', 'Excel'],
  ]);
  const buffer = Buffer.from(await book.xlsx.writeBuffer());
  await login(page);
  const dialog = await openImport(page);
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'Customers.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer,
  });
  const worksheet = dialog.getByRole('combobox', { name: 'Worksheet' });
  await expect(worksheet).toContainText('Notes');
  await worksheet.click();
  await page.getByRole('option', { name: 'Customers', exact: true }).click();
  await expect(worksheet).toContainText('Customers');
  await next(page);
  await expect(dialog.getByRole('combobox', { name: 'Map Email' })).toHaveText('Email');
  await expect(dialog).toContainText('excel@example.test');
  await next(page);
  await dialog.getByRole('button', { name: 'Review import', exact: true }).click();
  await dialog.getByRole('button', { name: 'Import contacts', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Contacts are ready' })).toBeVisible();
  const data = (await (await page.request.get('/api/contacts')).json()).data;
  expect(data.map((contact: { email: string }) => contact.email)).toEqual(['excel@example.test']);
});

import { expect, test, type Page } from '@playwright/test';
import { fixtureUrl, webUrl } from './origins';

const headers = { Origin: webUrl };
const unsubscribe = '<a href="{{{FLARE_UNSUBSCRIBE_URL}}}">Preferences</a>';
const status = (page: Page) => page.locator('[data-slot="page-status"]');
const toasts = (page: Page) => page.getByRole('region', { name: 'Notifications' });

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Work email', { exact: true }).fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/home$/);
}
async function post(page: Page, path: string, data: Record<string, unknown>) {
  const response = await page.request.post(`/api/${path}`, { headers, data });
  expect(response.ok()).toBe(true);
  return response.json();
}
const campaign = async (page: Page, name: string, over: Record<string, unknown> = {}) =>
  (
    await post(page, 'broadcasts', {
      name,
      sender: 'news@example.test',
      content: {
        subject: `About ${name}`,
        html: `<a href="https://shop.test/offer?x=1">Offer</a>${unsubscribe}`,
        variables: {},
      },
      ...over,
    })
  ).id as string;
const root = async (page: Page, id: string) =>
  (await page.request.get(`/api/platform/broadcasts/${id}`)).json();
const fits = (page: Page, width: number) =>
  expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(width);

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

test('the campaign list finds a subject, shows the author and works on several campaigns', async ({
  page,
}) => {
  await login(page);
  await post(page, 'contacts', { email: 'reader@example.test' });
  await campaign(page, 'Autumn letter');
  await campaign(page, 'Winter letter');
  const planned = await campaign(page, 'Spring letter');
  await post(page, `platform/broadcasts/${planned}/send`, {
    scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  await page.goto('/broadcasts');
  const table = page.getByRole('table', { name: 'Campaigns', exact: true });
  const rows = table.locator('tbody tr');
  await expect(rows).toHaveCount(3);
  await page.getByRole('searchbox', { name: 'Search campaigns' }).fill('about winter');
  await expect(rows).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Search campaigns' }).fill('');
  await expect(rows).toHaveCount(3);
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Written by' }).click();
  await page.keyboard.press('Escape');
  await expect(table.getByRole('columnheader', { name: 'Written by' })).toBeVisible();
  await page.reload();
  await expect(table.getByRole('columnheader', { name: 'Written by' })).toBeVisible();

  const bulk = page.getByRole('group', { name: 'Selected rows', exact: true });
  const everyRow = page.getByRole('checkbox', { name: 'Select every row on this page' });
  await everyRow.click();
  await bulk.getByRole('button', { name: 'Cancel', exact: true }).click();
  const ask = page.getByRole('alertdialog', { name: 'Cancel 1 campaign?' });
  await expect(ask).toContainText('2 other campaigns you selected are not going out');
  await ask.getByRole('button', { name: 'Cancel campaigns' }).click();
  await expect(toasts(page).getByText('1 campaign cancelled')).toBeVisible();
  expect((await root(page, planned)).status).toBe('draft');

  await rows.filter({ hasText: 'Autumn letter' }).getByRole('checkbox').click();
  await bulk.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Duplicate' }).click();
  await expect(rows).toHaveCount(4);
  await everyRow.click();
  await bulk.getByRole('button', { name: 'Delete drafts', exact: true }).click();
  await page
    .getByRole('alertdialog', { name: 'Delete 4 drafts?' })
    .getByRole('button', { name: 'Delete drafts' })
    .click();
  await expect(page.getByRole('heading', { name: 'Send your first campaign' })).toBeVisible();
});

test('a campaign that is not ready lists what to fix and is only sent on purpose', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await post(page, 'contacts', { email: 'reader@example.test' });
  const id = await campaign(page, 'Blocked letter', { blocked: 'marketing_not_approved' });
  await page.goto(`/broadcasts/${id}`);
  const send = () => page.getByRole('button', { name: 'Review and send now' }).click();
  await send();
  await page.getByRole('button', { name: 'Send to 1 person', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'This campaign is not ready' });
  await expect(dialog).toContainText('Marketing email is not approved for this workspace.');
  await expect(dialog.getByRole('button', { name: 'Send anyway' })).toBeDisabled();
  await fits(page, 390);
  await dialog.getByRole('button', { name: 'Fix it first' }).click();
  await expect(status(page)).toHaveText('Draft');
  await send();
  await page.getByRole('button', { name: 'Send to 1 person', exact: true }).click();
  await dialog.getByRole('checkbox', { name: 'Send it anyway' }).click();
  const request = page.waitForRequest((item) => item.url().endsWith('/send'));
  await dialog.getByRole('button', { name: 'Send anyway' }).click();
  expect((await request).postDataJSON()).toEqual({ allow_blocked: true });
  await expect(status(page)).toHaveText('Scheduled');
});

test('a planned campaign can be moved on purpose, but not past a check that never passes', async ({
  page,
}) => {
  await login(page);
  await post(page, 'contacts', { email: 'reader@example.test' });
  const id = await campaign(page, 'Planned letter');
  const at = new Date(Date.now() + 90_000_000).toISOString();
  await post(page, `platform/broadcasts/${id}/send`, { scheduled_at: at });
  const block = (blocked: string) =>
    page.request.patch(`/api/platform/broadcasts/${id}`, { headers, data: { blocked } });
  await block('marketing_not_approved');
  await page.goto(`/broadcasts/${id}`);
  const ask = async () => {
    await page.getByRole('button', { name: 'Reschedule campaign' }).click();
    await page.getByRole('button', { name: 'Schedule campaign', exact: true }).click();
  };
  await ask();
  const dialog = page.getByRole('dialog', { name: 'This campaign is not ready' });
  await dialog.getByRole('checkbox', { name: 'Schedule it anyway' }).click();
  const request = page.waitForRequest((item) => item.url().endsWith('/schedule'));
  await dialog.getByRole('button', { name: 'Schedule anyway' }).click();
  expect((await request).postDataJSON()).toMatchObject({ allow_blocked: true });
  await expect(dialog).toHaveCount(0);

  await block('unverified_domain');
  await ask();
  await expect(dialog).toContainText('The sender domain is not verified.');
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Schedule anyway' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Fix it first' }).click();
  await expect(status(page)).toHaveText('Scheduled');
});

test('the campaign list turns pages, filters on the server and shows the results', async ({
  page,
}) => {
  await login(page);
  for (let index = 1; index <= 27; index++) await campaign(page, `Letter ${index}`);
  const id = await campaign(page, 'Sent letter', {
    results: { recipients: 10, sent: 10, delivered: 9, opened: 3, clicked: 1 },
  });
  await page.request.patch(`/api/platform/broadcasts/${id}`, { headers, data: { status: 'sent' } });
  await page.goto('/broadcasts');
  const rows = page.getByRole('table', { name: 'Campaigns', exact: true }).locator('tbody tr');
  await expect(rows).toHaveCount(25);
  await expect(rows.first()).toContainText('90.0%');
  await expect(rows.first()).toContainText('33.3%');
  await page.getByRole('button', { name: 'Next page of campaigns' }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.last()).toContainText('Letter 1');
  await page.getByRole('radio', { name: /^Sent/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(/\?status=sent$/);
  await page.getByRole('radio', { name: /^Cancelled/ }).click();
  await expect(page.getByRole('button', { name: 'Show every campaign' })).toBeVisible();
  await page.getByRole('button', { name: 'Show every campaign' }).click();
  await page.getByRole('combobox', { name: 'Written by' }).click();
  await page.getByRole('option').nth(1).click();
  await expect(page).toHaveURL(/author=/);
  await expect(rows).toHaveCount(25);
});

test('the campaign list counts, sorts and filters by audience on the server', async ({ page }) => {
  await login(page);
  const { id: list } = await post(page, 'contact-lists', { name: 'Newsletter' });
  const sent = async (name: string, results: object, list_id?: string) => {
    const id = await campaign(page, name, { results, list_id });
    await page.request.patch(`/api/platform/broadcasts/${id}`, {
      headers,
      data: { status: 'sent' },
    });
    return id;
  };
  await sent('Quiet letter', { recipients: 10, sent: 10, delivered: 10, opened: 1 }, list);
  await sent('Loved letter', { recipients: 10, sent: 10, delivered: 10, opened: 9 });
  const broken = await sent('Broken letter', { recipients: 10, failed: 10 });
  const asked: string[] = [];
  page.on('request', (request) => {
    if (/\/api\/(platform\/)?broadcasts(\?|$)/.test(request.url())) asked.push(request.url());
  });
  await page.goto('/broadcasts');
  const main = page.getByRole('main');
  const table = page.getByRole('table', { name: 'Campaigns', exact: true });
  const rows = table.locator('tbody tr');
  await expect(rows).toHaveCount(3);
  expect(asked.every((url) => url.includes('limit='))).toBe(true);
  await expect(page.getByRole('radio', { name: /^Sent/ })).toContainText('3');
  await expect(page.getByRole('radio', { name: /^All/ })).toContainText('3');
  await page.getByRole('radio', { name: /^Failed/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Broken letter');
  await expect(rows.first()).toContainText('Failed');
  await page.getByRole('radio', { name: /^All/ }).click();

  await table.getByRole('button', { name: /Opened/ }).click();
  await expect(page).toHaveURL(/sort=opened/);
  await expect(rows.first()).toContainText('Loved letter');
  await page.getByRole('combobox', { name: 'Audience' }).click();
  await page.getByRole('option', { name: /^Newsletter/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Quiet letter');
  await page.reload();
  await expect(rows).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Audience' }).click();
  await page.getByRole('option', { name: 'Any audience' }).click();
  await expect(rows).toHaveCount(3);

  await page.request.patch(`/api/platform/broadcasts/${broken}`, {
    headers,
    data: { too_many: true },
  });
  await page.reload();
  await expect(main).toContainText('Sorted by date for now');
  await expect(main).toContainText('takes too long right now');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('Broken letter');
});

test('the contact list shows blocked people and custom fields from one answer', async ({
  page,
}) => {
  await login(page);
  await post(page, 'contact-properties', { name: 'city', type: 'string' });
  await post(page, 'contacts', {
    email: 'blocked@example.test',
    blocked_reason: 'complaint',
    properties: { city: 'Abidjan' },
  });
  await page.goto('/audience/contacts');
  const row = page.getByRole('row').filter({ hasText: 'blocked@example.test' });
  await expect(row).toContainText('Blocked');
  const single: string[] = [];
  page.on('request', (request) => {
    if (/\/api\/(platform\/)?contacts\/[\da-f-]{36}/.test(request.url()))
      single.push(request.url());
  });
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'City' }).click();
  await page.keyboard.press('Escape');
  await expect(row).toContainText('Abidjan');
  expect(single).toEqual([]);
});

test('a held back campaign says why it waits and when it goes on', async ({ page }) => {
  await login(page);
  const id = await campaign(page, 'Held letter', {
    waiting_reason: 'limit',
    retry_at: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const response = await page.request.patch(`/api/platform/broadcasts/${id}`, {
    headers,
    data: { status: 'sending', error: 'The daily limit of 100 emails is reached.' },
  });
  expect(response.ok()).toBe(true);
  await page.goto('/broadcasts');
  await page.getByRole('radio', { name: /^Waiting/ }).click();
  const row = page.getByRole('row', { name: /Held letter/ });
  await expect(row).toContainText('goes on tomorrow at');
  await row.getByRole('link', { name: 'Held letter' }).click();
  await expect(status(page)).toHaveText('Waiting');
  const main = page.getByRole('main');
  await expect(main).toContainText('Waiting: the sending limit is reached');
  await expect(main).toContainText('It goes on by itself tomorrow at');
});

test('link tags show a tagged link, are saved and can be taken off again', async ({ page }) => {
  await login(page);
  const id = await campaign(page, 'Été sale');
  await page.goto(`/broadcasts/${id}?edit=1`);
  await page.getByRole('button', { name: 'Edit email', exact: true }).click();
  const tags = page.getByRole('switch', { name: 'Tag the links for your visitor statistics' });
  await tags.click();
  await expect(page.getByLabel('Campaign', { exact: true })).toHaveValue('ete-sale');
  await page.getByLabel('Source', { exact: true }).fill('my news');
  await expect(
    page.getByText(
      'https://shop.test/offer?x=1&utm_source=my+news&utm_medium=email&utm_campaign=ete-sale',
    ),
  ).toBeVisible();
  const saves: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PATCH') saves.push(new URL(request.url()).pathname);
  });
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByText('my news, email, ete-sale')).toBeVisible();
  expect(saves).toEqual([`/api/broadcasts/${id}`]);
  expect((await root(page, id)).utm).toEqual({
    source: 'my news',
    medium: 'email',
    campaign: 'ete-sale',
  });
  await page.getByRole('button', { name: 'Edit draft', exact: true }).click();
  await page.getByRole('button', { name: 'Edit link tags', exact: true }).click();
  for (const label of ['Source', 'Medium', 'Campaign'])
    await page.getByLabel(label, { exact: true }).fill('');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(
    page.getByText('Fill in at least one tag, or turn link tags off.').first(),
  ).toBeVisible();
  await tags.click();
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Campaign audience' })).toBeVisible();
  expect((await root(page, id)).utm).toBeNull();
});

test('a sent campaign compares with the average, shows devices and starts a follow-up', async ({
  page,
}) => {
  await login(page);
  const id = await campaign(page, 'Sent letter');
  await page.request.patch(`/api/platform/broadcasts/${id}`, { headers, data: { status: 'sent' } });
  const counts = { recipients: 5, pending: 0, failed: 0, queued: 0, sent: 5, delivered: 5 };
  await page.route('**/api/platform/broadcasts/*/statistics', (route) =>
    route.fulfill({
      json: {
        ...counts,
        opened: 3,
        clicked: 1,
        skipped: 0,
        canceled: 0,
        bounced: 0,
        complained: 0,
        unsubscribed: 0,
        reasons: [],
        variants: [],
        activity: { unit: null, data: [] },
      },
    }),
  );
  await page.goto(`/broadcasts/${id}`);
  const results = page.getByRole('region', { name: 'Campaign results' });
  await expect(results).toContainText('Compared with your last 4 campaigns');
  const opened = results.getByRole('group', { name: 'Opened' });
  await expect(opened).toContainText('Average 40%');
  await expect(opened).toContainText('pt');
  await page.request.patch(`/api/platform/broadcasts/${id}`, {
    headers,
    data: { started_at: new Date().toISOString() },
  });
  await page.reload();
  await expect(opened).toContainText('Average 40%');
  await expect(opened).not.toContainText('pt');
  const devices = page.getByRole('region', { name: 'Opened on' });
  await expect(devices).toContainText('Phone');
  await expect(devices).toContainText('Read in Apple Mail (2), Gmail (1).');
  await expect(devices).toContainText('2 more opens were made by mail apps, not by people.');
  await page.getByRole('button', { name: 'Follow up', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Write a follow-up' });
  await expect(dialog.getByRole('radio', { name: 'Did not open it' })).toBeChecked();
  await expect(dialog).toContainText('Up to 2 people');
  await dialog.getByRole('radio', { name: 'Did not click' }).click();
  const request = page.waitForRequest((item) => item.url().endsWith('/follow-up'));
  await dialog.getByRole('button', { name: 'Create the draft' }).click();
  expect((await request).postDataJSON()).toEqual({ when: 'not_clicked' });
  await expect(page.getByRole('heading', { name: 'Edit campaign draft' })).toBeVisible();
  await expect(page.getByRole('main')).toContainText(
    'A follow-up, only for people who did not click in the first one',
  );
});

test('contacts sort by opens and a bulk action counts everyone who matches first', async ({
  page,
}) => {
  await login(page);
  for (let index = 0; index < 27; index++)
    await post(page, 'contacts', { email: `person-${index}@example.test`, opens: index });
  await post(page, 'contacts', { email: 'other@else.test', opens: 99 });
  await page.goto('/audience/contacts');
  const table = page.getByRole('table', { name: 'Contacts', exact: true });
  const rows = table.locator('tbody tr');
  await table.getByRole('button', { name: /^Opens/ }).click();
  await expect(rows.first()).toContainText('other@else.test');
  await page.getByRole('searchbox', { name: 'Search contacts' }).fill('example.test');
  await expect(page.getByText('1–25 of 27', { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Select every row on this page' }).click();
  await page.getByRole('button', { name: 'Select all 27', exact: true }).click();
  await page
    .getByRole('group', { name: 'Selected rows', exact: true })
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  const ask = page.getByRole('alertdialog', { name: 'Delete 27 people?' });
  await ask.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(toasts(page).getByText('27 people deleted')).toBeVisible();
  await page.getByRole('button', { name: 'Clear search and show all' }).click();
  await expect(rows).toHaveCount(1);
});

test('a person shows what happened and can be erased with a list of what stays', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  const { id } = await post(page, 'contacts', { email: 'gone@example.test', unsubscribed: true });
  const letter = await campaign(page, 'October campaign');
  await page.goto(`/audience/contacts/${id}`);
  await expect(page.getByRole('main')).toContainText('The October letter');
  await expect(page.getByRole('link', { name: 'October campaign' })).toHaveAttribute(
    'href',
    `/broadcasts/${letter}`,
  );
  await fits(page, 390);
  await page.getByRole('button', { name: /^More/ }).first().click();
  await page.getByRole('menuitem', { name: 'Erase personal data' }).click();
  await page
    .getByRole('alertdialog', { name: 'Erase everything about this person?' })
    .getByRole('button', { name: 'Erase for good' })
    .click();
  const done = page.getByRole('dialog', { name: 'This person is erased' });
  await expect(done).toContainText('2 emails');
  await expect(done).toContainText('they stay unsubscribed');
  await done.getByRole('button', { name: 'Back to contacts' }).click();
  await expect(page).toHaveURL(/\/audience\/contacts$/);
});

test('a large file is imported in the background and can be stopped', async ({ page }) => {
  await login(page);
  await page.goto('/audience/contacts');
  await page.getByRole('button', { name: 'Import contacts', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Import contacts', exact: true });
  const rows = Array.from({ length: 6000 }, (_, index) => `person-${index}@example.test,P${index}`);
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'Everyone.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(['Email,First Name', ...rows].join('\n')),
  });
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await dialog.getByRole('button', { name: 'Review import', exact: true }).click();
  await dialog.getByRole('button', { name: /^(Import contacts|Start)/ }).click();
  await expect(dialog.getByRole('progressbar')).toBeVisible();
  await expect(dialog).toContainText('4,201 of 9,000');
  await dialog.getByRole('button', { name: /^Stop/ }).click();
  const sure = page.getByRole('alertdialog');
  if (await sure.isVisible()) await sure.getByRole('button', { name: /^Stop/ }).click();
  await expect(dialog).toContainText(/stopped/i);
});

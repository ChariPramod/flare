import { test, expect, type Page } from '@playwright/test';
import { openPageGroup } from './workspace-view';
import { fixtureUrl, webUrl } from './origins';

async function login(page: Page) {
  await page.goto('/login');
  await expect(page.getByLabel(/code/i)).toHaveCount(0);
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: /^Good (morning|afternoon|evening)/ }),
  ).toBeVisible();
}
const post = (page: Page, path: string, data: unknown) =>
  page.request.post(`/api/${path}`, { headers: { Origin: webUrl }, data });

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

test('everyone starts in Campaigns, and the chosen view survives a reload', async ({ page }) => {
  await login(page);
  const views = page.getByRole('group', { name: 'Dashboard view' });
  const menu = page.getByRole('navigation', { name: 'Workspace pages' });
  await expect(views.getByRole('button', { name: 'Campaigns' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(menu.getByRole('link')).toHaveCount(12);
  await expect(menu.getByRole('link', { name: 'Workflows', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Publish changes', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Search pages', exact: true }).click();
  const search = page.getByRole('dialog', { name: 'Search workspace', exact: true });
  await expect(search.getByRole('option')).toHaveCount(30);
  await search.getByRole('combobox').fill('webhooks');
  await search.getByRole('option', { name: 'Webhooks', exact: true }).click();
  await expect(page).toHaveURL(/\/webhooks$/);
  await views.getByRole('button', { name: 'Developer' }).click();
  await expect(page).toHaveURL(/\/webhooks$/);
  await expect(menu.getByRole('link')).toHaveCount(5);
  await openPageGroup(page, 'Notifications');
  await expect(menu.getByRole('link')).toHaveCount(8);
  await expect(page.getByRole('button', { name: 'Publish changes', exact: true })).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await views.getByRole('button', { name: 'Campaigns' }).click();
  await expect(
    page.getByRole('heading', { name: /^Good (morning|afternoon|evening)/ }),
  ).toBeVisible();
});

test('the address of the old bridge page opens Environments', async ({ page }) => {
  await login(page);
  await page.goto('/bridge');
  await expect(page).toHaveURL(/\/environments$/);
  await expect(page.getByRole('heading', { name: 'Environments', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Configure/ })).toHaveCount(0);
  const card = (name: string) => page.getByRole('region', { name, exact: true });
  await expect(card('Development')).toContainText('All go to qa@example.test');
  await expect(card('Development')).toContainText('Active API keys3');
  await expect(card('Production')).toContainText('Emails go to their real recipients.');
  await expect(card('Production')).toContainText('Verified domains2');
  await expect(card('Production').getByRole('link')).toHaveCount(0);
  await card('Development').getByRole('link', { name: 'Change delivery mode' }).click();
  await expect(page).toHaveURL(/\/settings$/);
});

test('the setup strip says what is done, what is next, and leaves when all is done', async ({
  page,
}) => {
  await page.route('**/api/platform/test-inbox?*', (route) =>
    route.fulfill({ json: { data: [], has_more: false } }),
  );
  await login(page);
  const steps = page.locator('ol li[data-done]');
  const done = () =>
    steps.evaluateAll((items) =>
      items.map((item) => (item as HTMLElement).dataset.done === 'true'),
    );
  await expect(steps).toHaveCount(4);
  expect(await done()).toEqual([false, false, false, false]);
  await expect(page.getByRole('region', { name: 'Sending', exact: true })).toContainText(
    'Waiting for approval',
  );
  const setup = page.getByRole('region', { name: 'Finish setting up', exact: true });
  await expect(setup.getByRole('link', { name: 'Create key', exact: true })).toHaveAttribute(
    'href',
    '/api-keys?create=1',
  );
  await post(page, 'contacts', { email: 'first@example.test' });
  await page.reload();
  await expect(page.getByText('1 of 4 done', { exact: true })).toBeVisible();
  expect(await done()).toEqual([false, false, true, false]);
  await page.route('**/api/sending-policy', (route) =>
    route.fulfill({
      json: {
        state: 'approved',
        marketing_enabled: true,
        daily_limit: 100,
        usage: { reserved: 0, sent_24h: 0 },
      },
    }),
  );
  await page.route('**/api/domains', (route) =>
    route.fulfill({
      json: [{ id: 'one', name: 'example.test', status: 'verified', sending: true }],
    }),
  );
  let launched = '';
  await page.route('**/api/api-keys', (route) =>
    route.fulfill({ json: [{ id: 'one', name: 'Server', created_at: '2026-10-20T12:00:00Z' }] }),
  );
  await page.route('**/api/platform/test-inbox?*', (route) =>
    route.fulfill({
      json: {
        data: [
          { id: 'one', to: ['me@example.test'], subject: 'Hi', created_at: '2026-10-20T12:00:00Z' },
        ],
        has_more: false,
      },
    }),
  );
  for (const [name, counts] of [
    ['Broken', { failed: 100 }],
    ['Launch', { sent: 100, delivered: 50, opened: 25, clicked: 5, queued: 100 }],
  ] as const) {
    const made = await post(page, 'broadcasts', { name, results: { recipients: 100, ...counts } });
    launched = (await made.json()).id;
    await page.request.patch(`/api/platform/broadcasts/${launched}`, {
      headers: { Origin: webUrl },
      data: { status: 'sent', started_at: new Date().toISOString() },
    });
  }
  await page.reload();
  const launch = page.getByRole('region', { name: 'Last campaign', exact: true });
  await expect(launch).toContainText('Launch');
  await expect(launch).toContainText('Sent');
  await expect(launch).toContainText(/Delivered\s*50%\s*50/);
  await expect(launch).toContainText(/Opened\s*50%\s*25/);
  await expect(launch).toContainText(/Clicked\s*10%\s*5/);
  await expect(launch.getByRole('link', { name: 'See report' })).toHaveAttribute(
    'href',
    `/broadcasts/${launched}`,
  );
  await expect(
    page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Broken' }) }),
  ).toContainText('Failed');
  await expect(page.getByRole('region', { name: 'Sending', exact: true })).toHaveCount(0);
  await expect(setup).toHaveCount(0);
});

test('test mode is announced on Home with a way to change it', async ({ page }) => {
  await login(page);
  await expect(page.getByRole('status', { name: 'Test mode' })).toHaveCount(0);
  let settings: object = { delivery_mode: 'capture', redirect_to: null };
  await page.route('**/api/platform/settings', (route) => route.fulfill({ json: settings }));
  await page.reload();
  const banner = page.getByRole('status', { name: 'Test mode' });
  await expect(banner).toContainText('captured, not delivered');
  await expect(banner.getByRole('link', { name: 'Change delivery mode' })).toHaveAttribute(
    'href',
    '/settings',
  );
  settings = { delivery_mode: 'redirect', redirect_to: 'qa@example.test' };
  await page.reload();
  await expect(banner).toContainText('every email goes to qa@example.test');
});

test('a marketer groups, filters and exports contacts without JSON', async ({ page }) => {
  await login(page);
  await post(page, 'contact-properties', { name: 'city', type: 'string', fallback: null });
  await post(page, 'contact-lists', { name: 'Newsletter' });
  for (const [name, city] of [
    ['ada', 'Abidjan'],
    ['ben', 'Dakar'],
    ['chi', 'Abidjan'],
  ])
    await post(page, 'contacts', { email: `${name}@example.test`, properties: { city } });
  await page.goto('/audience/segments');
  await page.getByRole('button', { name: 'Create segment', exact: true }).click();
  const builder = page.getByRole('dialog', { name: 'Create a segment' });
  await builder.getByLabel('Segment name').fill('In Abidjan');
  await builder.getByRole('button', { name: 'Add condition', exact: true }).click();
  await page.getByRole('menuitem', { name: 'city', exact: true }).click();
  await page.keyboard.press('Escape');
  await builder.getByRole('button', { name: /^Comparison of condition 1/ }).click();
  await page.getByRole('menuitemradio', { name: 'is', exact: true }).click();
  await builder.getByRole('button', { name: 'Save segment', exact: true }).click();
  await expect(builder).toBeVisible();
  expect(await (await page.request.get('/api/audience-segments')).json()).toHaveLength(0);
  await builder.getByRole('button', { name: /^Value of condition 1/ }).click();
  await page.getByRole('textbox', { name: 'Value of condition 1', exact: true }).fill('Abidjan');
  await page.keyboard.press('Enter');
  await expect(builder.getByRole('status', { name: 'Matching contacts' })).toContainText(
    '2 contacts match',
  );
  await builder.getByRole('button', { name: 'Save segment', exact: true }).click();
  await expect(builder).toHaveCount(0);
  const segments = page.getByRole('table', { name: 'Segments', exact: true });
  await expect(segments.getByText('city is “Abidjan”')).toBeVisible();
  await segments.getByRole('link', { name: /^In Abidjan/ }).click();
  await expect(page.getByText('1–2 of 2', { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Select every row on this page', exact: true }).click();
  const bulk = page.getByRole('group', { name: 'Selected rows', exact: true });
  await bulk.getByRole('button', { name: 'Add to list', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Newsletter', exact: true }).click();
  const toasts = page.getByRole('region', { name: 'Notifications' });
  await expect(toasts.getByText('2 people added to Newsletter')).toBeVisible();
  await expect(bulk).toHaveCount(0);
  const contacts = page.getByRole('table', { name: 'Contacts', exact: true });
  await contacts
    .getByRole('row', { name: /ada@example\.test/ })
    .getByRole('checkbox')
    .click();
  await bulk.getByRole('button', { name: 'Unsubscribe', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Unsubscribe', exact: true })
    .click();
  await expect(toasts.getByText('1 person unsubscribed')).toBeVisible();
  await page
    .getByRole('radiogroup', { name: 'Segments', exact: true })
    .getByRole('radio', { name: /^Everyone/ })
    .click();
  await page.getByRole('button', { name: /^Add filter/ }).click();
  await page.getByRole('menuitem', { name: 'Status', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Unsubscribed', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/[?&]status=unsubscribed/);
  await expect(page.getByText('1–1 of 1', { exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('contacts.csv');
  await contacts.getByRole('link', { name: /ada@example\.test/ }).click();
  await expect(page.getByRole('heading', { name: 'Does not receive campaigns' })).toBeVisible();
  await expect(page.getByLabel('city')).toHaveValue('Abidjan');
});

test('an import creates a custom field and can skip rows with problems', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Import contacts' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Import contacts' });
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'Shop.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Email,City\nok@example.test,Abidjan\nbroken,Dakar\nshort@example.test\n'),
  });
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  const city = dialog.getByRole('combobox', { name: 'Map City', exact: true });
  await city.click();
  await page.getByRole('option', { name: 'Create custom field “city”', exact: true }).click();
  await expect(city).toContainText('Custom field: city');
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await dialog.getByRole('button', { name: 'Review import', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('2 rows have a problem');
  const submit = dialog.getByRole('button', { name: 'Import contacts', exact: true });
  let sent = 0;
  await page.route('**/api/contacts/import', (route) => {
    sent += 1;
    return route.continue();
  });
  await submit.click();
  await expect(dialog.getByRole('heading', { name: 'Review before importing' })).toBeVisible();
  expect(sent).toBe(0);
  await dialog.getByRole('checkbox', { name: 'Skip these rows and import the rest' }).click();
  await submit.click();
  await expect(dialog.getByText('1 contact saved')).toBeVisible();
  await expect(dialog.getByText('2 rows with problems skipped')).toBeVisible();
});

test('an import keeps the opt-outs of the rows it skips', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Import contacts' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Import contacts' });
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'Left.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Email,First name,Unsubscribed\ngone@example.test,yes\n'),
  });
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await dialog.getByRole('button', { name: 'Review import', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('1 opt-out is kept even if you skip');
  await dialog.getByRole('checkbox', { name: 'Skip this row and import the rest' }).click();
  await dialog.getByRole('button', { name: 'Import contacts', exact: true }).click();
  await expect(dialog.getByText('1 opt-out kept from skipped rows')).toBeVisible();
});

test('a paused client reads why on Home and in Settings, and nothing else', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/sending-policy`, { data: { viewer: true } });
  await login(page);
  const reason = 'Reason: Recipient feedback requires review';
  await expect(page.getByRole('region', { name: 'Sending', exact: true })).toContainText(reason);
  await page.goto('/settings');
  await expect(page.getByRole('region', { name: 'Sending is paused' })).toContainText(reason);
});

test('only a platform operator sees the way to the platform console', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: /, Browser test workspace$/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Platform console', exact: true })).toHaveCount(
    0,
  );
  await page.request.post(`${fixtureUrl}/fixtures/operator`, { data: { allowed: true } });
  await page.reload();
  await page.getByRole('button', { name: /, Browser test workspace$/ }).click();
  await page.getByRole('menuitem', { name: 'Platform console', exact: true }).click();
  await expect(page).toHaveURL(/\/operator$/);
});

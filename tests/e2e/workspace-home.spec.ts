import { test, expect, type Page } from '@playwright/test';
import { openPageGroup } from './workspace-view';

async function login(page: Page) {
  await page.goto('/login');
  await expect(page.getByLabel('Authenticator or recovery code')).toHaveCount(0);
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
}
const post = (page: Page, path: string, data: unknown) =>
  page.request.post(`/api/${path}`, { headers: { Origin: 'http://localhost:4310' }, data });

const results = {
  recipients: 100,
  pending: 0,
  failed: 0,
  queued: 0,
  sent: 0,
  delivered: 0,
  opened: 0,
  clicked: 0,
};

test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:4311/reset');
});

test('everyone starts in Campaigns, and the chosen view survives a reload', async ({ page }) => {
  await login(page);
  const views = page.getByRole('group', { name: 'Dashboard view' });
  const menu = page.getByRole('navigation', { name: 'Workspace pages' });
  await expect(views.getByRole('button', { name: 'Campaigns' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(menu.getByRole('link')).toHaveCount(10);
  await expect(menu.getByRole('link', { name: 'Workflows', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Publish changes', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Search pages', exact: true }).click();
  const search = page.getByRole('dialog', { name: 'Search workspace', exact: true });
  await expect(search.getByRole('option')).toHaveCount(29);
  await search.getByRole('combobox').fill('webhooks');
  await search.getByRole('option', { name: 'Webhooks', exact: true }).click();
  await expect(page).toHaveURL(/\/webhooks$/);
  await views.getByRole('button', { name: 'Developer' }).click();
  await expect(page).toHaveURL(/\/webhooks$/);
  await expect(menu.getByRole('link')).toHaveCount(6);
  await openPageGroup(page, 'Notifications');
  await expect(menu.getByRole('link')).toHaveCount(8);
  await expect(page.getByRole('button', { name: 'Publish changes', exact: true })).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await views.getByRole('button', { name: 'Campaigns' }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
});

test('the checklist says what is done, what is next, and leaves when all is done', async ({
  page,
}) => {
  await login(page);
  const steps = page.locator('ol li[data-done]');
  const done = () =>
    steps.evaluateAll((items) =>
      items.map((item) => (item as HTMLElement).dataset.done === 'true'),
    );
  await expect(steps).toHaveCount(4);
  expect(await done()).toEqual([false, false, false, false]);
  await expect(page.getByText('The platform team is reviewing your workspace.')).toBeVisible();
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
  await page.route('**/api/broadcasts', (route) =>
    route.fulfill({
      json: [
        {
          id: 'one',
          name: 'Launch',
          status: 'sent',
          scheduled_at: null,
          created_at: '2026-10-20T12:00:00Z',
          results: { ...results, sent: 100, delivered: 50, opened: 25, clicked: 5, queued: 100 },
        },
        {
          id: 'two',
          name: 'Broken',
          status: 'sent',
          scheduled_at: null,
          created_at: '2026-10-19T12:00:00Z',
          results: { ...results, failed: 100 },
        },
      ],
    }),
  );
  await page.reload();
  await expect(page.getByText('Ready to send', { exact: false }).first()).toBeVisible();
  const launch = page.getByRole('link', { name: /Launch/ });
  await expect(launch).toContainText('100 sent · 50% opened · 10% clicked');
  await expect(launch).toContainText('Sent');
  await expect(page.getByRole('link', { name: /Broken/ })).toContainText('Failed');
  await expect(page.getByRole('heading', { name: 'Getting started' })).toHaveCount(0);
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
  await builder.getByLabel('Field of condition 1').selectOption({ label: 'city' });
  await builder.getByLabel('Comparison of condition 1').selectOption({ label: 'is' });
  await expect(builder.getByRole('button', { name: 'Save segment' })).toBeDisabled();
  await builder.getByLabel('Value of condition 1').fill('Abidjan');
  await expect(builder.getByText('2 contacts match')).toBeVisible();
  await builder.getByRole('button', { name: 'Save segment' }).click();
  await expect(page.getByText('city is “Abidjan”')).toBeVisible();
  await page.getByRole('link', { name: 'In Abidjan', exact: true }).click();
  await expect(page.getByText('1–2 of 2 contacts', { exact: true })).toBeVisible();
  await page.getByLabel('Select every contact on this page').check();
  const bulk = page.getByRole('region', { name: 'Selected contacts' });
  await bulk.getByLabel('List to add to').selectOption({ label: 'Newsletter' });
  await bulk.getByRole('button', { name: 'Add to list', exact: true }).click();
  await expect(page.getByText('2 contacts added to Newsletter.')).toBeVisible();
  await expect(bulk).toHaveCount(0);
  await page.getByLabel('Select ada@example.test').check();
  await bulk.getByRole('button', { name: 'Unsubscribe', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('1 contact unsubscribed.')).toBeVisible();
  await page.getByLabel('Contact segment').selectOption('');
  await page.getByLabel('Subscription').selectOption('unsubscribed');
  await expect(page.getByText('1–1 of 1 contact', { exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('contacts.csv');
  await page.getByRole('link', { name: 'ada@example.test', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Does not receive campaigns' })).toBeVisible();
  await expect(page.getByLabel('city')).toHaveValue('Abidjan');
});

test('an import creates a custom field and can skip rows with problems', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Import contacts' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Import contacts' });
  await dialog.getByLabel('Contact file').setInputFiles({
    name: 'Shop.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Email,City\nok@example.test,Abidjan\nbroken,Dakar\nshort@example.test\n'),
  });
  await dialog.getByLabel('Map City').selectOption({ label: 'Create custom field “city”' });
  await expect(dialog.getByLabel('Map City')).toHaveValue('properties.city');
  await dialog.getByRole('button', { name: 'Review import', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('2 rows have a problem');
  const submit = dialog.getByRole('button', { name: 'Import contacts', exact: true });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel('Skip these rows and import the rest').check();
  await submit.click();
  await expect(dialog.getByText('1 contact saved')).toBeVisible();
  await expect(dialog.getByText('2 rows with problems skipped')).toBeVisible();
});

test('an import keeps the opt-outs of the rows it skips', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Import contacts' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Import contacts' });
  await dialog.getByLabel('Contact file').setInputFiles({
    name: 'Left.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Email,First name,Unsubscribed\ngone@example.test,yes\n'),
  });
  await dialog.getByRole('button', { name: 'Review import', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('1 opt-out is kept even if you skip');
  await dialog.getByLabel('Skip this row and import the rest').check();
  await dialog.getByRole('button', { name: 'Import contacts', exact: true }).click();
  await expect(dialog.getByText('1 opt-out kept from skipped rows')).toBeVisible();
});

test('a paused client reads why on Home and in Settings, and nothing else', async ({
  page,
  request,
}) => {
  await request.post('http://127.0.0.1:4311/fixtures/sending-policy', { data: { viewer: true } });
  await login(page);
  const reason = 'Reason: Recipient feedback requires review';
  await expect(page.getByRole('region', { name: 'Sending', exact: true })).toContainText(reason);
  await page.goto('/settings');
  await expect(page.getByRole('region', { name: 'Sending is paused' })).toContainText(reason);
});

test('only a platform operator sees the way to the platform console', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Platform console', exact: true })).toHaveCount(
    0,
  );
  await page.route('**/api/operator/session', (route) =>
    route.fulfill({ json: { user: {}, step_up_required: true, verified_until: null } }),
  );
  await page.reload();
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Platform console', exact: true }).click();
  await expect(page).toHaveURL(/\/operator$/);
});

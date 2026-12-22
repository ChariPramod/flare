import { expect, test, type Page } from '@playwright/test';
import { fixtureUrl, webUrl } from './origins';

const headers = { Origin: webUrl };
const variants = [
  { name: 'A', subject: 'Plain subject' },
  { name: 'B', subject: 'Bright subject' },
];
const people = [
  { id: 'one', email: 'ada@example.test', outcome: 'clicked', reason: null, variant: 'B' },
  {
    id: 'two',
    email: 'left@example.test',
    outcome: 'skipped',
    reason: 'The contact unsubscribed.',
    variant: null,
  },
];

async function sentCampaign(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Work email', { exact: true }).fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/home$/);
  const response = await page.request.post('/api/broadcasts', {
    headers,
    data: {
      name: 'Finished campaign',
      sender: 'news@example.test',
      content: {
        subject: 'Hello',
        html: '<a href="{{{FLARE_UNSUBSCRIBE_URL}}}">Preferences</a>',
        variables: {},
      },
    },
  });
  expect(response.ok()).toBe(true);
  const campaign = await response.json();
  await page.route(`**/api/broadcasts/${campaign.id}`, (route) =>
    route.fulfill({
      json: {
        ...campaign,
        status: 'sent',
        scheduled_at: '2026-12-01T10:00:00Z',
        finished_at: '2026-12-01T10:05:00Z',
        variants,
        test_percent: 50,
        winner_metric: 'click',
        decide_after_seconds: 60,
        winner: 1,
        stats: {
          recipients: [
            { status: 'queued', count: 4 },
            { status: 'skipped', count: 1 },
          ],
          messages: [{ status: 'sent', count: 4 }],
          events: [{ type: 'opened', count: 2 }],
        },
      },
    }),
  );
  return campaign.id as string;
}

async function withRust(page: Page) {
  const counts = { recipients: 5, pending: 0, failed: 0, queued: 4, sent: 4, delivered: 4 };
  await page.route('**/api/platform/broadcasts/*/statistics', (route) =>
    route.fulfill({
      json: {
        ...counts,
        opened: 2,
        clicked: 1,
        skipped: 1,
        canceled: 0,
        bounced: 1,
        complained: 0,
        unsubscribed: 1,
        reasons: [{ reason: 'The contact unsubscribed.', count: 1 }],
        variants: variants.map(({ name }, index) => ({
          ...counts,
          name,
          sent: index ? 3 : 1,
          delivered: index ? 3 : 1,
          opened: index,
          clicked: index,
          unsubscribed: 0,
          winner: index === 1,
        })),
        rest: { ...counts, sent: 8, delivered: 8, opened: 2, clicked: 0 },
        activity: {
          unit: 'hour',
          data: [
            { at: '2026-12-01T10:00:00Z', delivered: 4, opened: 2, clicked: 1, unsubscribed: 1 },
          ],
        },
      },
    }),
  );
  await page.route('**/api/platform/broadcasts/*/clicked-links?*', (route) =>
    route.fulfill({
      json: {
        data: [{ id: 'l', url: 'https://example.test/offer', clicks: 3, unique_clicks: 1 }],
        has_more: false,
      },
    }),
  );
  await page.route('**/api/platform/broadcasts/*/recipients?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const data = people.filter(
      (row) =>
        (params.get('type') !== 'unsent' || row.outcome === 'skipped') &&
        row.email.includes(params.get('email') ?? ''),
    );
    return route.fulfill({ json: { data, has_more: false } });
  });
}

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

test('a sent campaign shows rates, the winning version, links and who got it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await withRust(page);
  const id = await sentCampaign(page);
  await page.goto(`/broadcasts/${id}`);
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Sent');
  const results = page.getByRole('region', { name: 'Campaign results' });
  await expect(results).toContainText('50%');
  await expect(results).toContainText('25%');
  await expect(results).toContainText('some mail apps hide or fake opens');
  await expect(results).toContainText('The contact unsubscribed. (1)');
  const test = page.getByRole('region', { name: 'A/B test results' });
  await expect(test).toContainText('Version B won');
  await expect(test.getByRole('row', { name: /Bright subject/ })).toContainText('1 (33%)');
  await expect(test.getByRole('row', { name: /Everyone else.*Got version B/ })).toContainText(
    '2 (25%)',
  );
  await expect(page.getByRole('region', { name: 'Most clicked links' })).toContainText('/offer');
  const recipients = page.getByRole('region', { name: 'Recipients', exact: true });
  await expect(recipients).toContainText('ada@example.test');
  const filters = recipients.getByRole('group', { name: 'Filter recipients' });
  await filters.getByRole('button', { name: /^Not sent/ }).click();
  await expect(recipients).not.toContainText('ada@example.test');
  await expect(recipients).toContainText('left@example.test');
  await filters.getByRole('button', { name: /^All/ }).click();
  await recipients.getByLabel('Search recipients by email').fill('nobody');
  await expect(recipients).toContainText('No recipients match.');
  await filters.getByRole('button', { name: /^Bounced/ }).click();
  await recipients.getByLabel('Search recipients by email').fill('ada+1');
  const exported = page.waitForRequest((request) => request.url().includes('format=csv'));
  const download = page.waitForEvent('download');
  await recipients.getByRole('button', { name: 'Export CSV' }).click();
  const query = new URL((await exported).url()).searchParams;
  expect(Object.fromEntries(query)).toEqual({ type: 'bounced', email: 'ada+1', format: 'csv' });
  expect((await download).suggestedFilename()).toBe('recipients.csv');
  await page.route('**/api/platform/broadcasts/*/recipients?*format=csv', (route) =>
    route.fulfill({ status: 422, json: { message: 'Filter first to export fewer.' } }),
  );
  await recipients.getByRole('button', { name: 'Export CSV' }).click();
  await expect(recipients.getByRole('alert')).toHaveText('Filter first to export fewer.');
  await expect(page.getByRole('region', { name: 'Pre-send checklist' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('without the Rust server the report still shows the basic numbers', async ({ page }) => {
  await page.route('**/api/platform/broadcasts/**', (route) =>
    route.fulfill({ status: 404, json: { message: 'Not found' } }),
  );
  const id = await sentCampaign(page);
  await page.goto(`/broadcasts/${id}`);
  const results = page.getByRole('region', { name: 'Campaign results' });
  await expect(results).toContainText('Recipients');
  await expect(results).toContainText('50%');
  await expect(results.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Recipients', exact: true })).toHaveCount(0);
});

test('an A/B test is saved with the campaign', async ({ page }) => {
  await page.route('**/api/platform/broadcasts?*', (route) =>
    route.fulfill({ json: { data: [], has_more: false } }),
  );
  await sentCampaign(page);
  await page.goto('/broadcasts');
  await page.getByRole('main').getByRole('link', { name: 'New campaign', exact: true }).click();
  const form = page.getByRole('region', { name: 'New campaign', exact: true });
  await form.getByLabel('Campaign name', { exact: true }).fill('Contest');
  await form.getByLabel('From address', { exact: true }).fill('news@example.test');
  await form.getByRole('button', { name: 'Continue', exact: true }).click();
  await form.getByRole('button', { name: 'Write HTML instead', exact: true }).click();
  await form.getByLabel('Email subject', { exact: true }).fill('Plain subject');
  await form
    .getByLabel('Email HTML', { exact: true })
    .fill('<a href="{{{FLARE_UNSUBSCRIBE_URL}}}">Preferences</a>');
  await form.getByLabel('Test different subjects and send the best one').check();
  await form.getByLabel('Version B subject').fill('Bright subject');
  await form.getByLabel('Winner has the most').click();
  await page.getByRole('option', { name: /^Clicks/ }).click();
  const saved = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/api/broadcasts'),
  );
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  const body = (await saved).postDataJSON();
  expect(body.variants.map((item: { subject: string }) => item.subject)).toEqual([
    'Plain subject',
    'Bright subject',
  ]);
  expect(body.winner_metric).toBe('click');
  expect(body.decide_after_seconds).toBeGreaterThanOrEqual(60);
});

test('viewing the email of a sent campaign shows it as designed, without an editor', async ({
  page,
}) => {
  await page.route('**/api/platform/**', (route) =>
    route.fulfill({ status: 404, json: { message: 'Not found' } }),
  );
  const id = await sentCampaign(page);
  await page.route('**/api/templates/*?version=1', (route) =>
    route.fulfill({
      json: {
        subject: 'News for {{city}}',
        html: '<!DOCTYPE html><html><body><h1>Hi {{first_name}}</h1><p>{{city}}</p></body></html>',
        text_body: 'Hi {{first_name}}',
        variables: { city: 'your city' },
        design: { blocks: [] },
      },
    }),
  );
  await page.goto(`/broadcasts/${id}`);
  await page.getByRole('button', { name: 'View email', exact: true }).click();
  const email = page.getByRole('dialog', { name: 'Campaign email' });
  await expect(email).toContainText('It can no longer be changed.');
  await expect(email).toContainText('Plain subject');
  const body = page.frameLocator('iframe[title="Campaign email preview"]');
  await expect(body.getByRole('heading', { name: 'Hi Alex' })).toBeVisible();
  await expect(body.getByText('your city')).toBeVisible();
  await email.getByRole('radiogroup', { name: 'Version' }).getByRole('radio').nth(1).click();
  await expect(email).toContainText('Bright subject');
  await expect(email.locator('textarea')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/broadcasts/${id}$`));
});

test('editing a draft made with the API keeps the names and weights of its A/B test', async ({
  page,
}) => {
  await page.route('**/api/platform/**', (route) =>
    route.fulfill({ status: 404, json: { message: 'Not found' } }),
  );
  await sentCampaign(page);
  const created = await page.request.post('/api/broadcasts', {
    headers,
    data: {
      name: 'Even split',
      sender: 'news@example.test',
      content: { subject: 'Main', html: '<a href="{{{FLARE_UNSUBSCRIBE_URL}}}">x</a>' },
      variants: [
        { name: 'Red', subject: 'Red subject', weight: 3 },
        { name: 'Blue', subject: 'Blue subject', weight: 1 },
      ],
    },
  });
  const { id } = await created.json();
  await page.goto(`/broadcasts/${id}`);
  const save = async (part: string, change: () => Promise<void>) => {
    await page.getByRole('button', { name: 'Edit draft', exact: true }).click();
    await page.getByRole('button', { name: `Edit ${part}`, exact: true }).click();
    await change();
    const request = page.waitForRequest((item) => item.method() === 'PATCH');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    const body = (await request).postDataJSON();
    await expect(page.getByRole('region', { name: 'Campaign audience' })).toBeVisible();
    return body;
  };
  const renamed = await save('name', () =>
    page.getByLabel('Campaign name', { exact: true }).fill('Renamed split'),
  );
  expect(renamed).not.toHaveProperty('variants');
  await expect(page.getByRole('heading', { name: 'Renamed split' })).toBeVisible();
  const changed = await save('a/b test', () =>
    page.getByLabel('Version Blue subject').fill('Navy subject'),
  );
  expect(changed).toMatchObject({
    variants: [
      { name: 'Red', subject: 'Red subject', weight: 3 },
      { name: 'Blue', subject: 'Navy subject', weight: 1 },
    ],
    test_percent: null,
    winner_metric: null,
    decide_after_seconds: null,
  });
});

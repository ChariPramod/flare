import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { platformIds } from './platform-fixture.js';
import { openPage, startInDeveloperView } from './workspace-view';
import { fixtureUrl } from './origins';

const api = fixtureUrl;
async function login(page: Page) {
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}
async function start(page: Page, request: APIRequestContext, options = {}) {
  await request.post(`${api}/fixtures/platform`, { data: options });
  await login(page);
}
test.beforeEach(async ({ request }) => {
  await request.post(`${api}/reset`);
});

async function choose(page: Page, label: string, option: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test('monitoring shows totals, charts the chosen number and keeps filters in the address', async ({
  page,
  request,
}) => {
  await start(page, request);
  await openPage(page, 'Monitoring', 'Monitoring');
  const totals = page.getByRole('group', { name: 'Totals' });
  await expect(totals.getByRole('button')).toHaveCount(8);
  await expect(totals.getByRole('button', { name: /^Delivered/ })).toContainText('% of sent');
  await expect(page.getByRole('region', { name: 'Sent per hour' })).toBeVisible();

  await totals.getByRole('button', { name: /^Bounced/ }).press('Enter');
  await choose(page, 'Period', 'Last 7 days');
  const chart = page.getByRole('region', { name: 'Bounced per day' });
  await expect(chart.getByRole('application', { name: /^Bounced per day/ })).toBeVisible();
  await chart.getByText('Show the numbers').click();
  await expect(chart.getByRole('row')).toHaveCount(8);

  await choose(page, 'Period', 'Last 24 hours');
  await expect(page.getByRole('region', { name: 'Bounced per hour' })).toBeVisible();
  const filtered = page.waitForRequest(
    (sent) =>
      sent.url().includes('/metrics/timeseries') &&
      sent.url().includes(`domain_id=${platformIds.domain}`) &&
      sent.url().includes('granularity=hourly'),
  );
  await choose(page, 'Domain', 'mail.acme.test');
  await filtered;
  await page.getByRole('button', { name: 'Include test emails', exact: true }).click();
  await expect(page).toHaveURL(/days=1.*domain_id=.*include_sandbox=true/);
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Period', exact: true })).toHaveText(
    'Last 24 hours',
  );
  await expect(page.getByRole('combobox', { name: 'Domain', exact: true })).toHaveText(
    'mail.acme.test',
  );
  await expect(page.getByRole('region', { name: 'Bounced per hour' })).toBeVisible();
});

test('monitoring explains deliverability, bounces, speed, links, usage and live events', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto('/monitoring');
  await expect(page.getByRole('status', { name: '1 open alert' })).toHaveText('1 alert');
  await expect(page.getByRole('list', { name: 'Open alerts' })).toContainText(
    'Bounce rate is 2.4%',
  );
  const health = page.getByRole('region', { name: 'Deliverability' });
  await expect(health.getByRole('link')).toHaveText(['news.acme.test', 'mail.acme.test']);
  await expect(health.getByRole('list', { name: 'Next steps for news.acme.test' })).toHaveText(
    'Add the DNS records shown on the domain’s page, then verify the domain.',
  );
  await expect(health).not.toContainText('GET /');
  await health.getByText('By mailbox provider').click();
  await expect(health.getByRole('row', { name: /gmail\.com/ })).toContainText('3.1%');
  await expect(page.getByRole('region', { name: 'Bounce reasons' })).toContainText(
    'The mailbox does not exist. Remove the address.',
  );
  await expect(
    page.getByRole('table', { name: 'Where your email goes' }).getByRole('row', { name: /gmail/ }),
  ).toContainText('640 ms');
  await expect(page.getByRole('region', { name: 'Top links' })).toContainText('301');
  await expect(page.getByRole('progressbar', { name: 'Last 24 hours' })).toHaveAttribute(
    'aria-valuetext',
    '600 of 1,000',
  );
  const activity = page.getByRole('region', { name: 'Events', exact: true });
  await expect(activity.getByRole('listitem')).toHaveCount(5);
  await activity.getByRole('button', { name: 'Problems only' }).click();
  await expect(activity.getByRole('listitem')).toHaveCount(2);
});

test('one failing report does not hide the others', async ({ page, request }) => {
  await start(page, request);
  await page.route('**/metrics/bounces**', (route) =>
    route.fulfill({ status: 500, json: { message: 'The report took too long.' } }),
  );
  await page.goto('/monitoring');
  const bounces = page.getByRole('region', { name: 'Bounce reasons' });
  await expect(bounces.getByRole('alert')).toContainText('The report took too long.');
  await expect(page.getByRole('region', { name: 'Top links' })).toContainText('301');
  await page.unroute('**/metrics/bounces**');
  await bounces.getByRole('button', { name: 'Retry' }).click();
  await expect(bounces).toContainText('The mailbox does not exist');
});

test('the email timeline shows each server conversation and explains failures', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto(`/emails/${platformIds.bouncedEmail}`);
  const timeline = page.getByRole('region', { name: 'Timeline' });
  const steps = timeline.locator('ol > li');
  await expect(steps).toHaveCount(8);
  await expect(steps.nth(2)).toContainText('accepted the email but refused 1 recipient');
  await expect(steps.nth(2)).toContainText('142.250.102.27 · Encrypted with TLSv1.3 · 804 ms');
  await steps.nth(2).getByText('Show the conversation with the server').click();
  await expect(steps.nth(2).getByRole('row')).toHaveCount(12);
  await expect(steps.nth(2).getByRole('row', { name: /550/ })).toContainText('RCPT TO');
  const bounce = steps.filter({ hasText: 'Bounced:' });
  await expect(bounce).toContainText('The mailbox does not exist.');
  await expect(bounce).toContainText('What to do: Check the address for typos');
  await expect(steps.filter({ hasText: 'Webhook for' }).getByRole('link')).toHaveAttribute(
    'href',
    '/webhooks',
  );
  await expect(steps.last()).toContainText('Probably a mail app or a security scanner');
  await expect(page.getByRole('heading', { name: 'Timeline' })).toHaveCount(1);
});

test('the test inbox lists, filters, previews safely and clears captured emails', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto('/test-inbox');
  const emails = page.getByRole('group', { name: 'Captured emails' });
  await expect(page.getByText('This environment keeps every email here')).toBeVisible();
  await expect(emails.locator('tbody tr')).toHaveCount(2);
  await page.getByRole('button', { name: 'Older' }).click();
  await expect(emails.locator('tbody tr')).toHaveCount(1);
  await expect(emails.getByRole('link')).toContainText('Your order has shipped');
  await page.goBack();
  await expect(emails.locator('tbody tr')).toHaveCount(2);

  await page.getByLabel('Subject contains').fill('code');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page).toHaveURL(/subject=code/);
  await emails.getByRole('link', { name: 'Your code is 482913' }).click();
  await expect(page.getByText('482913', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy code 482913' })).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'https://app.acme.test/verify?token=abc' }),
  ).toHaveAttribute('rel', 'noreferrer noopener');
  const preview = page.getByTitle('Email preview');
  await expect(preview).toHaveAttribute('sandbox', '');
  await expect(preview.contentFrame().getByRole('heading')).toHaveText('Your code is 482913');
  await page.getByRole('tab', { name: 'Headers', exact: true }).click();
  await expect(page.getByText('signup-482913')).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Test inbox' })
    .click();
  await page.getByRole('button', { name: 'Clear inbox' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Clear inbox' }).click();
  await expect(page.getByRole('main').getByText('No captured emails')).toBeVisible();
});

test('a domain shows what is wrong with each record, its health and DKIM rotation', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto(`/domains/${platformIds.domain}`);
  const records = page.getByRole('region', { name: 'DNS records' });
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Partially failed');
  await expect(records.getByRole('row')).toHaveCount(5);
  await expect(records.getByRole('row', { name: /TXT SPF/ })).toContainText('Failed');
  await expect(
    records
      .getByRole('list', { name: 'Records to fix' })
      .getByRole('listitem')
      .filter({ hasText: 'SPF TXT' }),
  ).toContainText('Found: v=spf1 include:_spf.google.com ~all');
  await expect(records.getByRole('row', { name: /DMARC/ })).toContainText('Recommended');
  await expect(records.getByText('Recommended')).toHaveCount(1);
  const health = page.getByRole('region', { name: 'Domain health' });
  await expect(health).toContainText('55 out of 100');
  await expect(health.getByRole('list', { name: 'Checks' })).toContainText('SPF fails');
  await expect(health.getByRole('list', { name: 'Findings' })).toContainText(
    'What to do: Publish the return path record',
  );

  await records.getByRole('button', { name: 'Rotate DKIM key' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('The current key keeps signing');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Create new key' }).click();
  await expect(records.getByText('A new DKIM key is waiting for its DNS record')).toBeVisible();
  await expect(records.getByRole('row', { name: /flare9z8y/ })).toContainText('New key');
  await expect(records.getByRole('button', { name: 'Rotate DKIM key' })).toBeDisabled();

  await page.getByRole('button', { name: 'Verify DNS records' }).click();
  await expect(records.getByText('Found:')).toHaveCount(0);
});

test('alert rules can be created, changed and deleted', async ({ page, request }) => {
  await start(page, request);
  await page.goto('/alerts');
  await expect(page.getByRole('region', { name: 'Open alerts' })).toContainText(
    'Bounce rate is 2.4%',
  );
  const rules = page.getByRole('table', { name: 'Alert rules' });
  await expect(rules.getByRole('row', { name: /Slow delivery/ })).toContainText(
    'Delivery time reaches 300 seconds over the last 90 minutes',
  );

  await page.getByRole('button', { name: 'New alert rule' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Alert at (%)')).toHaveValue('4');
  await choose(page, 'Measure', 'Emails waiting');
  await expect(dialog.getByLabel('Alert at')).toHaveValue('1,000');
  await expect(dialog.getByLabel('Measured over (minutes)')).toHaveCount(0);
  await dialog.getByLabel('Name', { exact: false }).fill('Queue is long');
  const people = dialog.getByRole('textbox', { name: 'Email these people' });
  await people.fill('ops@acme.test');
  await people.press('Enter');
  await people.fill('on-call@acme.test');
  await people.press('Enter');
  const created = page.waitForRequest(
    (sent) => sent.method() === 'POST' && sent.url().endsWith('/alerts/rules'),
  );
  await dialog.getByRole('button', { name: 'Create rule' }).click();
  expect((await created).postDataJSON()).toEqual({
    metric: 'queue_depth',
    name: 'Queue is long',
    threshold: 1000,
    emails: ['ops@acme.test', 'on-call@acme.test'],
    enabled: true,
  });
  await expect(dialog).toHaveCount(0);
  await expect(rules.getByRole('row', { name: /Queue is long/ })).toContainText('Not checked yet');

  await page.getByRole('button', { name: 'Edit Bounces are high' }).click();
  await expect(dialog.getByLabel('Measure', { exact: true })).toBeDisabled();
  await dialog.getByLabel('Alert at (%)').fill('3.5');
  await dialog.getByLabel('Rule is on').uncheck();
  await dialog.getByRole('button', { name: 'Save rule' }).click();
  const edited = rules.getByRole('row', { name: /Bounces are high/ });
  await expect(edited).toContainText('Bounce rate reaches 3.5% over the last hour');
  await expect(edited).toContainText('Off');

  await page.getByRole('button', { name: 'Delete Queue is long' }).click();
  await page.getByRole('button', { name: 'Delete rule', exact: true }).click();
  await expect(rules.getByRole('row', { name: /Queue is long/ })).toHaveCount(0);
});

test('the delivery mode changes only after confirmation', async ({ page, request }) => {
  await start(page, request);
  await page.goto('/settings/sending');
  const panel = page.getByRole('region', { name: 'Delivery mode' });
  const save = panel.getByRole('button', { name: 'Save delivery mode' });
  await expect(panel).toContainText('Where emails from Development go');
  await expect(panel.getByLabel(/^Capture/)).toBeChecked();
  await expect(save).toBeDisabled();
  await panel.getByLabel(/^Redirect/).check();
  await save.click();
  await expect(panel.getByText('Enter the address that gets every email.')).toBeVisible();
  await panel.getByLabel('Send every email to').fill('nobody@invalid.test');
  await save.click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(panel.getByText(/^Invalid redirect_to field\./)).toBeVisible();
  await panel.getByLabel('Send every email to').fill('dev@acme.test');
  await save.click();
  await expect(page.getByRole('alertdialog')).toContainText('instead of its real recipients');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await page.reload();
  await expect(panel.getByLabel(/^Redirect/)).toBeChecked();
  await page.goto('/test-inbox');
  await expect(page.getByText('so your emails do not appear here')).toBeVisible();
});

test('a viewer can read everything and change nothing', async ({ page, request }) => {
  await start(page, request, { viewer: true });
  await page.goto('/alerts');
  const rules = page.getByRole('table', { name: 'Alert rules' });
  await expect(rules.getByText('Bounces are high', { exact: true })).toBeVisible();
  await expect(page.getByText('Your role can read rules but not change them.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'New alert rule' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Edit|Delete) / })).toHaveCount(0);
  await page.goto('/test-inbox');
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Your code is 482913' }),
  ).toBeVisible();
  await expect(
    page.getByText('Clearing the inbox needs the editor, admin or owner role.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Clear inbox' })).toHaveCount(0);
  await page.goto(`/domains/${platformIds.domain}`);
  await expect(
    page.getByText('Verifying and changing this domain needs the editor, admin or owner role.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rotate DKIM key' })).toHaveCount(0);
  await page.goto('/settings/sending');
  await expect(page.getByRole('radio', { name: /^Live/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save delivery mode' })).toHaveCount(0);
});

test('without the Rust engine new pages say so and existing pages stay as they were', async ({
  page,
  request,
}) => {
  await start(page, request, { running: false });
  for (const [path, title] of [
    ['/monitoring', 'Monitoring'],
    ['/test-inbox', 'Test inbox'],
    ['/alerts', 'Alerts'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.getByText('The Rust email engine is not running')).toBeVisible();
    await expect(page.locator('.error-box')).toHaveCount(0);
  }
  await page.goto('/settings/sending');
  await expect(page.getByRole('heading', { name: 'Sending', exact: true, level: 2 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Delivery mode' })).toHaveCount(0);
  await page.goto(`/domains/${platformIds.domain}`);
  await expect(page.getByRole('button', { name: 'Copy dkim record' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Health', exact: true })).toHaveCount(0);
  await page.goto(`/emails/${platformIds.bouncedEmail}`);
  await expect(page.getByText('Accepted by Flare')).toBeVisible();
  await expect(page.locator('.error-box')).toHaveCount(0);
});

for (const theme of ['light', 'dark'] as const)
  for (const width of [390, 768, 1440])
    test(`new pages fit a ${width}px screen in the ${theme} theme`, async ({ page, request }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((value) => localStorage.setItem('flare-theme', value), theme);
      await start(page, request);
      for (const path of [
        '/monitoring',
        '/alerts',
        '/test-inbox',
        `/test-inbox/${platformIds.testEmail}`,
        `/domains/${platformIds.domain}`,
        `/emails/${platformIds.bouncedEmail}`,
        '/settings',
      ]) {
        await page.goto(path);
        await expect(
          page
            .locator('main .panel, main [data-slot="card"], main [data-slot="data-table"]')
            .first(),
        ).toBeVisible();
        await expect(page.locator('main .skeleton-lines')).toHaveCount(0);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
          path,
        ).toBe(0);
      }
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    });

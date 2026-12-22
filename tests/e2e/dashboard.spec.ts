import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openPage, startInDeveloperView } from './workspace-view';
import { fixtureUrl, webUrl } from './origins';
async function login(page: Page) {
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}
async function turnOnTwoFactor(page: Page) {
  await page.getByRole('button', { name: 'Set up two-factor', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Set up authenticator', exact: true }),
  ).toBeDisabled();
  await page.getByLabel('Current password').fill('browser-test-password');
  await page.getByRole('button', { name: 'Set up authenticator', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copy authenticator secret' })).toBeVisible();
  await page.getByLabel('Six-digit code').fill('123456');
  await expect(page.getByText('Save these recovery codes')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy authenticator secret' })).toHaveCount(0);
  await expect(page.getByText('browser-recovery-one', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'I’ve saved my codes', exact: true }).click();
  await expect(page.getByText('Enabled', { exact: true })).toBeVisible();
  await expect(page.getByText('Save these recovery codes')).toHaveCount(0);
}
async function turnOffTwoFactor(page: Page) {
  await page.getByRole('button', { name: 'Turn off', exact: true }).click();
  await page.getByLabel('Current password').fill('browser-test-password');
  await page.getByLabel('Authenticator or recovery code').fill('browser-recovery-two');
  await page
    .getByRole('button', { name: 'Disable two-factor authentication', exact: true })
    .click();
  await expect(page.getByText('Not enabled', { exact: true })).toBeVisible();
  await expect(page.getByText('Save these recovery codes')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copy authenticator secret' })).toHaveCount(0);
}
test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});
test('enrolls MFA, shows recovery codes once, requires recovery on login and clears disabled setup', async ({
  page,
}) => {
  await login(page);
  await page.goto('/settings/security');
  await turnOnTwoFactor(page);
  await turnOffTwoFactor(page);
  await turnOnTwoFactor(page);
  await page.reload();
  await expect(page.getByText('Enabled', { exact: true })).toBeVisible();
  await expect(page.getByText('Save these recovery codes')).toHaveCount(0);
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Six-digit code')).toBeFocused();
  await page.getByRole('button', { name: 'Use a recovery code', exact: true }).click();
  await page.getByLabel('Recovery code', { exact: true }).fill('browser-recovery-one');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await page.goto('/settings/security');
  await turnOffTwoFactor(page);
});
test('sign in, create and edit a workflow, trigger it, and inspect activity', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  const cookie = (await page.context().cookies()).find((c) => c.name === 'flare_session');
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe('Lax');
  expect(await page.evaluate(() => document.cookie)).not.toContain('flare_session');
  let redundantSwitches = 0;
  await page.route('**/api/session/switch', async (route) => {
    redundantSwitches++;
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });
  await page.getByLabel('Environment', { exact: true }).selectOption({ label: 'Development' });
  await openPage(page, 'Notifications', 'Workflows');
  await page.getByRole('button', { name: 'Create workflow', exact: true }).click();
  await page.getByLabel('Workflow name').fill('Welcome customers');
  await page.getByRole('dialog').getByRole('button', { name: 'Create workflow' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome customers' })).toBeVisible();
  await page.getByRole('button', { name: 'Add first step' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Email / })
    .click();
  await page.getByRole('tab', { name: 'Content', exact: true }).click();
  await page.getByRole('button', { name: /^All settings as JSON/ }).click();
  const editor = page.getByRole('textbox', { name: 'Editor content', exact: true });
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('broken');
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText(
    JSON.stringify({ subject: 'Welcome', body: '<p>Welcome aboard.</p>' }),
  );
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText('Revision 2')).toBeVisible();
  await page.screenshot({ path: 'test-results/workflow-canvas.png', fullPage: true });
  await page.getByRole('button', { name: 'Test workflow' }).click();
  await page.getByRole('radio', { name: /^Send a test/ }).click();
  await page.getByRole('button', { name: 'Run test' }).click();
  await expect(page.getByRole('heading', { name: 'Trigger accepted' })).toBeVisible();
  await page.getByRole('link', { name: 'See this trigger in Activity' }).click();
  await expect(page.getByRole('heading', { name: 'What happened' })).toBeVisible();
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Accepted');
  expect(redundantSwitches).toBe(0);
  expect(errors).toEqual([]);
});
test('activity keeps the saved trigger while its runs do not load, and cancels a fanout parent', async ({
  page,
  request,
}) => {
  const fixture = await (await request.post(`${fixtureUrl}/fixtures/activity`)).json();
  await login(page);
  await page.goto(`/activity/${fixture.accepted}`);
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Accepted');
  await expect(page.getByText('The runs could not be loaded')).toBeVisible();
  await expect(page.getByText('The runs are not available right now.')).toBeVisible();
  await expect(page.locator('pre')).toContainText('Saved payload survives an outage');
  await expect(page.getByRole('button', { name: /^Cancel (run|trigger)$/ })).toHaveCount(0);
  await page.goto(`/activity/${fixture.queued}`);
  await expect(page.getByText('It has not started yet')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel trigger', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('This cancels all runs from this trigger');
  await expect(dialog).toContainText('Messages already sent cannot be taken back.');
  const canceled = page.waitForRequest(
    (req) =>
      req.method() === 'DELETE' && new URL(req.url()).pathname.startsWith('/api/events/trigger/'),
  );
  await dialog.getByRole('button', { name: 'Cancel trigger', exact: true }).click();
  expect(new URL((await canceled).url()).pathname).toBe(`/api/events/trigger/${fixture.parent}`);
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Cancelled');
  await expect(page.getByText('The cancellation is on its way')).toBeVisible();
  await expect(page.locator('pre')).toContainText('Queued child payload');
  await expect(page.getByRole('button', { name: 'Cancel trigger', exact: true })).toHaveCount(0);
});
test('a waiting run can be cancelled while completed, failed and missing runs cannot', async ({
  page,
  request,
}) => {
  const fixture = await (await request.post(`${fixtureUrl}/fixtures/activity`)).json();
  await login(page);
  for (const [id, label] of [
    [fixture.completed, 'Sent: Email.'],
    [fixture.failed, 'Sent: Email. Not sent: In-app and SMS.'],
    [fixture.missing, 'There is no run to show'],
  ]) {
    await page.goto(`/activity/${id}`);
    await expect(page.getByText(label, { exact: true })).toBeVisible();
    await expect(page.locator('[data-slot="page-status"]')).toHaveText('Accepted');
    await expect(page.getByRole('button', { name: 'Cancel trigger', exact: true })).toHaveCount(0);
  }
  await page.goto(`/activity/${fixture.delayed}`);
  const steps = page.getByRole('region', { name: 'What happened', exact: true });
  await expect(steps).toContainText('Wait two days');
  await expect(steps).toContainText('Last call');
  await page.getByRole('button', { name: 'Cancel trigger', exact: true }).click();
  const canceled = page.waitForRequest(
    (req) =>
      req.method() === 'DELETE' &&
      new URL(req.url()).pathname === `/api/events/trigger/${fixture.parent}`,
  );
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Cancel trigger', exact: true })
    .click();
  await canceled;
  await expect(page.getByText('The cancellation is on its way')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel trigger', exact: true })).toHaveCount(0);
});
test('domain DNS records, verification contract, email submission and raw source', async ({
  page,
}) => {
  await login(page);
  await openPage(page, 'Email', 'Domains');
  await page.getByRole('button', { name: 'Add domain', exact: true }).click();
  await page.getByLabel('Domain name').fill('notifications.example.test');
  await page.getByRole('dialog').getByRole('button', { name: 'Add domain', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'DNS records' })).toBeVisible();
  await expect(
    page.getByText('flare._domainkey.notifications.example.test', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Verify DNS records' }).click();
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Verified');
  await page.screenshot({ path: 'test-results/domain-records.png', fullPage: true });
  await openPage(page, 'Email', 'Emails');
  await page.getByRole('button', { name: 'Send email', exact: true }).click();
  await page.getByLabel('From', { exact: true }).fill('hello@notifications.example.test');
  await page.getByRole('textbox', { name: 'To', exact: true }).fill('recipient@example.test');
  await page.getByLabel('Subject', { exact: true }).fill('Browser contract email');
  await page.locator('textarea[name="body"]').fill('Hello from the browser contract test.');
  await page.getByRole('dialog').getByRole('button', { name: 'Send email', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Browser contract email' })).toBeVisible();
  await expect(page.getByText('smtp · accepted')).toBeVisible();
  await page.getByRole('tab', { name: 'Raw MIME' }).click();
  await expect(page.getByText('Browser fixture MIME', { exact: false })).toBeVisible();
});
test('production guard, origin validation, tenant switch denial, responsive shell', async ({
  page,
}) => {
  await login(page);
  await openPage(page, 'Notifications', 'Workflows');
  await expect(
    page.getByRole('heading', { name: 'Workflows', exact: true, level: 1 }),
  ).toBeVisible();
  await page.getByLabel('Environment', { exact: true }).selectOption({ label: 'Production' });
  await expect(page.getByText('Workflows are read-only here.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create workflow', exact: true })).toHaveCount(0);
  const forbidden = await page.request.post('/api/emails', {
    headers: { Origin: 'https://untrusted.example' },
    data: {},
  });
  expect(forbidden.status()).toBe(403);
  const wrongTenant = await page.request.post('/api/session/switch', {
    headers: { Origin: webUrl },
    data: {
      orgId: '00000000-0000-4000-8000-000000000099',
      environmentId: '00000000-0000-4000-8000-000000000003',
    },
  });
  expect(wrongTenant.status()).toBe(403);
  await page.setViewportSize({ width: 820, height: 1180 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/tablet-shell.png', fullPage: true });
  await page.getByRole('button', { name: 'Toggle color theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('webhook creation, signed-event details, replay, redacted logs and metrics', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  await openPage(page, 'Configuration', 'Webhooks');
  await page.getByRole('button', { name: 'Add endpoint' }).click();
  await page.getByLabel('Endpoint name').fill('Production receiver');
  await page.getByLabel('URL', { exact: true }).fill('https://receiver.example.test/events');
  await page.getByRole('button', { name: 'Save endpoint' }).click();
  await expect(page.getByRole('heading', { name: 'Save your signing secret' })).toBeVisible();
  await expect(page.locator('[data-slot="secret-value"]')).toContainText('whsec_');
  await page.getByRole('button', { name: 'I’ve saved it' }).click();
  await page
    .getByRole('main')
    .getByRole('link', { name: /Production receiver/ })
    .click();
  await expect(page.getByRole('heading', { name: 'Production receiver' })).toBeVisible();
  await page.getByRole('button', { name: 'Send test', exact: true }).click();
  await page.getByRole('button', { name: 'Send test event', exact: true }).click();
  await expect(page.getByText('Your server answered 204')).toBeVisible();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: /^webhook\.test/ }).click();
  await expect(page.getByRole('heading', { name: 'Attempt history' })).toBeVisible();
  await expect(page.getByText('Attempt 1 · 204')).toBeVisible();
  await page.getByRole('button', { name: 'Replay', exact: true }).click();
  const replayResponse = page.waitForResponse(
    (r) => r.url().includes('/replay') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Replay event', exact: true }).click();
  expect((await replayResponse).ok()).toBe(true);
  await expect(page.getByRole('alertdialog')).toBeHidden();
  await page.screenshot({ path: 'test-results/webhook-delivery.png', fullPage: true });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await openPage(page, 'Monitoring', 'Logs');
  await page.getByRole('button', { name: 'Add filter' }).click();
  await page.getByRole('menuitem', { name: 'Status code', exact: true }).click();
  await page.getByRole('textbox', { name: 'Status code', exact: true }).fill('201');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page).toHaveURL(/status=201/);
  await page.getByRole('button', { name: /\/v1\/webhooks/ }).click();
  await expect(page.getByRole('heading', { name: 'Response body' })).toBeVisible();
  await expect(page.locator('pre').filter({ hasText: 'REDACTED' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await openPage(page, 'Monitoring', 'Logs');
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await downloaded).suggestedFilename()).toBe('flare-requests.csv');
  const initialMetrics = page.waitForResponse((r) => r.url().includes('/api/metrics?'));
  await openPage(page, 'Monitoring', 'Metrics');
  await expect(page.getByRole('heading', { name: 'Delivery metrics' })).toBeVisible();
  await expect(page.getByText('Bounce rate exceeds 4%.')).toBeVisible();
  await expect(
    page.getByRole('group', { name: 'Totals' }).locator('[data-slot="card"]').first(),
  ).toHaveText('Sent12');
  const first = await initialMetrics;
  const firstTo = new URL(first.url()).searchParams.get('to');
  const refreshed = page.waitForResponse(
    (r) => r.url().includes('/api/metrics?') && new URL(r.url()).searchParams.get('to') !== firstTo,
  );
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  expect((await refreshed).ok()).toBe(true);
  await expect(
    page
      .getByRole('application', { name: /^Email delivery over time/ })
      .locator('svg path')
      .first(),
  ).toHaveAttribute('d', /^M/);
  await page.screenshot({ path: 'test-results/delivery-metrics.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('audience preferences, template preview/version and scheduled broadcast cancellation', async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await login(page);
  await openPage(page, 'Campaigns', 'Contacts');
  await page.getByRole('button', { name: 'Add contact', exact: true }).click();
  await page.getByLabel('Email address', { exact: true }).fill('alex@example.test');
  await page.getByLabel('First name', { exact: true }).fill('Alex');
  await page.getByRole('button', { name: 'Save contact', exact: true }).click();
  await page.getByRole('link', { name: /alex@example\.test/ }).click();
  await page.getByRole('button', { name: 'Create preference link', exact: true }).click();
  const preference = await page.getByLabel('Preference link', { exact: true }).inputValue();
  const publicContext = await browser.newContext();
  const publicPage = await publicContext.newPage();
  await publicPage.goto(preference);
  await expect(publicPage.getByRole('heading', { name: 'Email preferences' })).toBeVisible();
  await publicPage.getByRole('checkbox', { name: /Unsubscribe from all marketing emails/ }).check();
  await publicPage.getByRole('button', { name: 'Save preferences', exact: true }).click();
  await expect(publicPage.getByRole('status').filter({ hasText: 'saved' })).toBeVisible();
  await publicPage.screenshot({ path: 'test-results/preference-page.png', fullPage: true });
  await publicContext.close();
  await openPage(page, 'Campaigns', 'Templates');
  await page.getByRole('button', { name: 'Create template', exact: true }).click();
  await page.getByRole('dialog').getByText('HTML code', { exact: true }).click();
  await page.getByLabel('Template name').fill('Monthly news');
  await page.getByLabel('Template identifier').fill('monthly-news');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create template', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Monthly news' })).toBeVisible();
  await page
    .getByRole('textbox', { name: 'HTML', exact: true })
    .fill('<h1>Hello {{first_name}}</h1><a href="{{{FLARE_UNSUBSCRIBE_URL}}}">Preferences</a>');
  await page.getByRole('button', { name: 'Save and preview', exact: true }).click();
  await expect(
    page.frameLocator('iframe[title="Email preview"]').getByRole('heading', { name: 'Hello Alex' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Version 1 · monthly-news', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/template-editor.png', fullPage: true });
  expect(
    (
      await page.request.post('/api/contacts', {
        headers: { Origin: webUrl },
        data: { email: 'campaign-reader@example.test', first_name: 'Reader' },
      })
    ).ok(),
  ).toBe(true);
  await openPage(page, 'Campaigns', 'Campaigns');
  await page
    .getByRole('main')
    .getByRole('link', { name: /^(New|Write a) campaign$/ })
    .first()
    .click();
  await page.getByLabel('Campaign name').fill('October news');
  await page.getByLabel('From address').fill('news@example.test');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('radio', { name: 'Use saved template', exact: true }).click();
  await page.getByLabel('Email template').fill('Monthly');
  await page.getByRole('option', { name: 'Monthly news · v1' }).click();
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'October news' })).toBeVisible();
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
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Scheduled');
  await page.getByRole('button', { name: 'Cancel campaign', exact: true }).click();
  await page
    .getByRole('alertdialog', { name: 'Cancel campaign?' })
    .getByRole('button', { name: 'Cancel campaign', exact: true })
    .click();
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Draft');
  expect(errors).toEqual([]);
});

test('automation sequence editor, test event, wait timeline and cancellation', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  const contact = await page.request.post('/api/contacts', {
    headers: { Origin: webUrl },
    data: { email: 'test@example.test' },
  });
  expect(contact.ok()).toBe(true);
  await openPage(page, 'Campaigns', 'Automations');
  await page.getByRole('button', { name: 'Create automation', exact: true }).click();
  await page.getByLabel('Automation name', { exact: true }).fill('Welcome sequence');
  await page.getByLabel('Automation identifier', { exact: true }).fill('welcome-sequence');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create automation', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Welcome sequence' })).toBeVisible();
  await page.getByRole('button', { name: /^Starts when a contact has/ }).click();
  await page.getByLabel('Trigger event', { exact: true }).fill('signed_up');
  await page.locator('[data-step]:not([data-step="trigger:event"])').click();
  await page.getByRole('combobox', { name: 'Unit of time' }).click();
  await page.getByRole('option', { name: 'seconds', exact: true }).click();
  await page.getByLabel('How long', { exact: true }).fill('120');
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Save and turn on', exact: true }).click();
  await expect(page.getByText('Revision 2', { exact: true })).toBeVisible();
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Active');
  await page.screenshot({ path: 'test-results/automation-editor.png', fullPage: true });
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await page.getByRole('radio', { name: /^Send test event/ }).click();
  await page.getByRole('button', { name: 'Submit event', exact: true }).click();
  await page.getByRole('button', { name: 'Open the run', exact: true }).click();
  const run = page.getByRole('dialog', { name: 'Automation run', exact: true });
  await expect(run.getByText('Waiting', { exact: true })).toBeVisible();
  await run.getByRole('button', { name: 'Cancel run', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Cancel the run', exact: true })
    .click();
  await expect(run.getByText('Cancelled', { exact: true })).toBeVisible();
  await page.goto('/workflows');
  await page.getByRole('button', { name: 'Publish changes', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('checkbox', { name: /welcome-sequence/ })
    .check();
  await page.getByRole('button', { name: 'Publish 1 selected', exact: true }).click();
  await expect(
    page.getByRole('dialog').getByRole('listitem').filter({ hasText: 'welcome-sequence' }),
  ).toContainText('Automation');
  await expect(
    page.getByText('All selected resources and engine updates are verified.', { exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test('inbound envelope, sandboxed HTML and authenticated downloads', async ({ page }) => {
  await login(page);
  await openPage(page, 'Email', 'Received email');
  await page.getByRole('link', { name: 'Support request', exact: true }).click();
  await expect(
    page.getByText('sender@example.test → support@example.test', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Please help with my account.', { exact: true })).toBeVisible();
  const outbound: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('remote-image.invalid')) outbound.push(r.url());
  });
  await page.getByRole('tab', { name: 'HTML preview', exact: true }).click();
  await expect(
    page
      .frameLocator('iframe[title="Received HTML preview"]')
      .getByRole('heading', { name: 'Support request' }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => Object.prototype.hasOwnProperty.call(window, 'compromised')),
  ).toBe(false);
  expect(outbound).toEqual([]);
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'note.txt · 4 bytes', exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe('note.txt');
  await page.screenshot({ path: 'test-results/inbound-detail.png', fullPage: true });
});

test('layout versions and translation dictionary import/export', async ({ page }) => {
  await login(page);
  await openPage(page, 'Notifications', 'Layouts');
  await page.getByRole('button', { name: 'Create layout', exact: true }).click();
  await page.getByLabel('Layout name', { exact: true }).fill('Company wrapper');
  await page.getByLabel('Layout identifier', { exact: true }).fill('company-wrapper');
  await page.getByRole('button', { name: 'Create wrapper', exact: true }).click();
  await expect(page).toHaveURL(/\/layouts\/company-wrapper$/);
  await page
    .getByLabel('Layout HTML')
    .fill('<header>Company</header><main>{{{body}}}</main><footer>Thank you</footer>');
  await page.getByRole('button', { name: 'Save layout version', exact: true }).click();
  await expect(page.getByText('Version 2 · company-wrapper', { exact: true })).toBeVisible();
  await expect(
    page
      .frameLocator('iframe[title="Layout preview"]')
      .getByText('Your email content appears here.'),
  ).toBeVisible();
  await page.screenshot({ path: 'test-results/layout-editor.png', fullPage: true });
  await openPage(page, 'Notifications', 'Workflows');
  await page.getByRole('button', { name: 'Create workflow', exact: true }).click();
  await page.getByLabel('Workflow name', { exact: true }).fill('Localized welcome');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create workflow', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Localized welcome', exact: true })).toBeVisible();
  await openPage(page, 'Notifications', 'Translations');
  await page.getByRole('combobox', { name: 'Translation workflow' }).click();
  await page.getByRole('option', { name: 'Localized welcome', exact: true }).click();
  await page.getByLabel('New key', { exact: true }).fill('greeting');
  await page.getByRole('button', { name: 'Add key', exact: true }).click();
  await page.getByLabel('greeting in American English', { exact: true }).fill('Hello');
  await page.getByRole('button', { name: 'Save American English', exact: true }).click();
  await expect(page.getByText(/^Version 1\. Use a text/)).toBeVisible();
  await page.getByRole('button', { name: 'Add a language', exact: true }).click();
  await page.getByLabel('Language', { exact: true }).fill('fr_FR');
  await page.getByRole('button', { name: 'Add language', exact: true }).click();
  const french = page.getByLabel('greeting in French (France)', { exact: true });
  await expect(french).toBeVisible();
  await page.locator('input[type="file"][aria-label="Import JSON"]').setInputFiles({
    name: 'fr_FR.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"greeting":"Bonjour"}'),
  });
  await expect(french).toHaveValue('Bonjour');
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Export JSON', exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe('localized-welcome.fr_FR.json');
});

test('publication selection, durable status and completed resource timeline', async ({ page }) => {
  await login(page);
  await openPage(page, 'Notifications', 'Workflows');
  await page.getByRole('button', { name: 'Create workflow', exact: true }).click();
  await page.getByLabel('Workflow name').fill('Publish example');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create workflow', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Publish example', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Publish changes', exact: true }).click();
  await page.getByRole('dialog').getByRole('checkbox').first().check();
  await page.getByRole('button', { name: 'Publish 1 selected', exact: true }).click();
  await expect(
    page.getByText('All selected resources and engine updates are verified.', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('dialog').getByRole('listitem').filter({ hasText: 'publish-example' }),
  ).toContainText('Workflow');
  await page.screenshot({ path: 'test-results/publication-status.png', fullPage: true });
});

test('inspects a failed operation and redrives it through the API', async ({ page }) => {
  await login(page);
  await openPage(page, 'Monitoring', 'Dead letters');
  await expect(page.getByRole('heading', { name: 'Dead letters', exact: true })).toBeVisible();
  const failed = page.getByRole('main').getByRole('button', { name: /^Notification/ });
  await failed.click();
  await expect(
    page.getByRole('dialog').getByText('The provider is not configured', { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: 'test-results/dead-letter-recovery.png', fullPage: true });
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(failed).toBeHidden();
  await expect(page.getByText('Nothing has failed')).toBeVisible();
});

test('lets an owner explicitly delegate publication when creating a full-access key', async ({
  page,
}) => {
  await login(page);
  await page.goto('/api-keys');
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill('Deployment CLI');
  await page
    .getByRole('dialog')
    .getByRole('combobox', { name: /Permission/ })
    .click();
  await page.getByRole('option', { name: 'Full access', exact: true }).click();
  await page.getByRole('checkbox', { name: /Allow publication/ }).check();
  const request = page.waitForRequest(
    (r) => r.url().endsWith('/api/platform/api-keys') && r.method() === 'POST',
  );
  await page.getByRole('button', { name: 'Create key', exact: true }).click();
  expect((await request).postDataJSON()).toMatchObject({
    permission: 'full_access',
    allow_publish: true,
  });
  await expect(page.getByRole('heading', { name: 'Save your API key', exact: true })).toBeVisible();
});

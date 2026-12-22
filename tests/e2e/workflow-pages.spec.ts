import { test, expect, type Page } from '@playwright/test';
import { startInDeveloperView } from './workspace-view';
import { fixtureUrl } from './origins';

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});
async function login(page: Page) {
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}

test('a run says why each step did not reach the person and can be tried again', async ({
  page,
  request,
}) => {
  const fixture = await (await request.post(`${fixtureUrl}/fixtures/activity`)).json();
  await login(page);
  await page.goto(`/activity/${fixture.failed}?workflow=progress-fixture`);
  const steps = page.getByRole('region', { name: 'What happened', exact: true });
  await expect(steps).toContainText('In-app is off for this person');
  await expect(steps).toContainText('This environment has no active sms integration');
  await expect(steps.getByRole('link', { name: 'Open integrations' })).toHaveAttribute(
    'href',
    '/integrations',
  );
  await steps.getByRole('button', { name: /^Retry/ }).click();
  await expect(steps).toContainText('Sent: Email.');
  await expect(steps.getByRole('button', { name: /^Retry/ })).toHaveCount(0);
});

test('the activity feed finds the runs of one person', async ({ page, request }) => {
  await request.post(`${fixtureUrl}/fixtures/activity`);
  await login(page);
  await page.goto('/activity?view=people&workflow=progress-fixture&q=nobody');
  await expect(page.getByText('No run matches', { exact: true })).toBeVisible();
  await expect(page.getByText('browser-inbox-reader')).toHaveCount(0);
  await page.goto('/activity?view=people&workflow=progress-fixture&q=browser-inbox-reader');
  await expect(page.getByRole('row').filter({ hasText: 'browser-inbox-reader' })).toHaveCount(3);
  await page.getByRole('row').filter({ hasText: 'Failed' }).getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: 'What happened' })).toBeVisible();
});

test('adds one person and many people, and names the row that was refused', async ({ page }) => {
  await login(page);
  await page.goto('/subscribers');
  await page.getByRole('button', { name: 'Add subscriber', exact: true }).click();
  const one = page.getByRole('dialog', { name: 'Add subscriber', exact: true });
  await one.getByLabel('Subscriber ID').fill('ada');
  await one.getByLabel('Email address').fill('ada@example.test');
  await one.getByRole('button', { name: 'Add subscriber', exact: true }).click();
  await expect(one).toBeHidden();
  await page.goto('/subscribers');
  await page.getByRole('button', { name: 'Add many', exact: true }).click();
  const many = page.getByRole('dialog', { name: 'Add many subscribers', exact: true });
  await many
    .getByLabel('Rows')
    .fill('subscriber_id,email\nfelix,felix@example.test\nnadia,not-an-address');
  await many.getByRole('button', { name: 'Add 2 people', exact: true }).click();
  await expect(many.getByRole('list', { name: 'Rows that were refused' })).toContainText(
    'Line 3, nadia',
  );
  await many.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('searchbox').fill('felix');
  await expect(page.getByRole('row').filter({ hasText: 'felix' })).toHaveCount(1);
  await expect(page.getByRole('row').filter({ hasText: 'ada@example.test' })).toHaveCount(0);
});

test('creates a topic, adds people and takes them out', async ({ page }) => {
  await login(page);
  await page.goto('/topics');
  await page.getByRole('button', { name: 'Create topic', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Release notes');
  await expect(dialog.getByLabel('Key')).toHaveValue('release-notes');
  await dialog.getByRole('button', { name: 'Create topic', exact: true }).click();
  const change = page.getByRole('button', { name: 'Change people in Release notes' });
  const count = page
    .getByRole('row')
    .filter({ hasText: 'release-notes' })
    .locator('td[data-kind="number"]');
  await change.click();
  await dialog.getByRole('textbox', { name: 'Subscriber IDs' }).fill('ada felix');
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Add 2 people', exact: true }).click();
  await expect(count).toHaveText('2');
  await change.click();
  await dialog.getByRole('radio', { name: 'Take people out', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Subscriber IDs' }).fill('ada');
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Take out 1 person', exact: true }).click();
  await expect(count).toHaveText('1');
});

test('connects providers from the catalogue, hides secrets, changes and removes them', async ({
  page,
}) => {
  await login(page);
  await page.goto('/integrations');
  const connected = page.getByRole('list', { name: 'Connected integrations' });
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Connect Flare Inbox', exact: true }).click();
  await expect(dialog.getByRole('textbox')).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(connected.getByRole('group', { name: 'Flare Inbox' })).toContainText('Active');
  await expect(page.getByRole('button', { name: 'Connect Flare Inbox' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Connect Twilio', exact: true }).click();
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog.getByText('Enter the auth token.')).toBeVisible();
  const token = dialog.getByLabel('Auth token', { exact: true });
  await expect(token).toHaveAttribute('type', 'password');
  await dialog.getByLabel('Account SID').fill('AC-fixture');
  await token.fill('fixture-secret');
  await dialog.getByLabel('Sender').fill('+15550100');
  const sent = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/api/integrations'),
  );
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({
    identifier: 'twilio',
    name: 'Twilio',
    provider: 'twilio',
    channel: 'sms',
    credentials: { accountSid: 'AC-fixture', token: 'fixture-secret', from: '+15550100' },
    primary: true,
  });
  const twilio = connected.getByRole('group', { name: 'Twilio' });
  await expect(twilio).toContainText('Primary');
  await expect(page.getByText('fixture-secret')).toHaveCount(0);

  await twilio.getByRole('button', { name: 'More for Twilio' }).click();
  await page.getByRole('menuitem', { name: 'Change' }).click();
  await dialog.getByRole('switch', { name: 'Active' }).click();
  await expect(dialog.getByRole('switch', { name: 'Primary' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(twilio).toContainText('Inactive');
  await expect(twilio).not.toContainText('Primary');

  await twilio.getByRole('button', { name: 'More for Twilio' }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Remove integration', exact: true })
    .click();
  await expect(twilio).toHaveCount(0);
});

test('starts a workflow from a starter', async ({ page }) => {
  await login(page);
  await page.goto('/workflows');
  await page.getByRole('button', { name: 'Create workflow', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create workflow', exact: true });
  await dialog.getByLabel('Workflow name').fill('Order updates');
  const starters = dialog.getByRole('radio');
  expect(await starters.count()).toBeGreaterThan(3);
  await starters.nth(2).click();
  const sent = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/api/workflows'),
  );
  await dialog.getByRole('button', { name: 'Create workflow', exact: true }).click();
  const body = (await sent).postDataJSON();
  expect(body.name).toBe('Order updates');
  expect(body.steps.length).toBeGreaterThan(0);
  await expect(page).toHaveURL(/\/workflows\/order-updates$/);
});

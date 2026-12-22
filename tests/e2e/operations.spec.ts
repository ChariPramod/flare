import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { operationsIds } from './operations-fixture.js';
import { fixtureUrl } from './origins';
import { startInDeveloperView } from './workspace-view';

async function start(page: Page, request: APIRequestContext, options = {}) {
  await request.post(`${fixtureUrl}/reset`);
  await request.post(`${fixtureUrl}/fixtures/platform`, { data: options });
  await request.post(`${fixtureUrl}/fixtures/paused-webhook`);
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const sent = (page: Page, method: string, path: string) =>
  page.waitForRequest((call) => call.method() === method && call.url().endsWith(path));

test('a webhook is added with chosen events and a header for a gateway', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto('/webhooks');
  await button(page, 'Add endpoint').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('checkbox', { name: /^Every email event/ })).toBeChecked();
  await expect(dialog.getByText('4 of 7 events chosen')).toBeVisible();
  await button(page, 'Show the email events').click();
  await dialog.getByRole('checkbox', { name: /^email\.queued/ }).click();
  await button(page, 'See a sample of email.sent').click();
  await expect(dialog.locator('pre')).toContainText('Sending this example');
  await dialog.getByLabel('Search events').fill('removed');
  await dialog.getByRole('checkbox', { name: /^contact\.deleted/ }).click();
  await expect(dialog.getByText('4 of 7 events chosen')).toBeVisible();

  await button(page, 'Add a header').click();
  await dialog.getByLabel('Header 1 name').fill('x-gateway-key');
  await button(page, 'Save endpoint').click();
  await expect(dialog.getByText('Give the endpoint a name')).toBeVisible();
  await expect(dialog.getByText('Enter the value, or remove this header')).toBeVisible();
  await dialog.getByLabel('Endpoint name').fill('Billing');
  await dialog.getByLabel('URL', { exact: true }).fill('https://billing.acme.test/hooks');
  await dialog.getByLabel('Value', { exact: true }).fill('gateway-value');
  const created = sent(page, 'POST', '/webhooks');
  await button(page, 'Save endpoint').click();
  const body = (await created).postDataJSON();
  expect(body.events.toSorted()).toEqual([
    'contact.deleted',
    'email.bounced',
    'email.delivered',
    'email.sent',
  ]);
  expect(body.headers).toEqual({ 'x-gateway-key': 'gateway-value' });
  await button(page, 'I’ve saved it').click();
  await page.getByRole('link', { name: /Billing/ }).click();
  await expect(page.getByRole('region', { name: 'Endpoint' })).toContainText('x-gateway-key');
  await expect(page.getByText('gateway-value')).toHaveCount(0);
});

test('moving a webhook to another server asks for its headers again', async ({ page, request }) => {
  await start(page, request);
  await page.goto(`/webhooks/${operationsIds.webhook}`);
  await button(page, 'Edit').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Flare does not show the values again.')).toBeVisible();
  await dialog.getByLabel('URL', { exact: true }).fill('https://new.acme.test/hooks');
  await expect(dialog.getByText('This is another server')).toBeVisible();
  await expect(dialog.getByLabel('Header 1 name')).toHaveValue('x-gateway-key');
  await button(page, 'Save endpoint').click();
  await expect(dialog.getByText('Enter the value, or remove this header')).toBeVisible();
  await button(page, 'Remove header x-gateway-key').click();
  const saved = sent(page, 'PATCH', `/webhooks/${operationsIds.webhook}`);
  await button(page, 'Save endpoint').click();
  expect((await saved).postDataJSON()).toMatchObject({
    endpoint: 'https://new.acme.test/hooks',
    headers: {},
  });
  await expect(dialog).toHaveCount(0);
});

test('a webhook that was turned off says why and sends what it missed', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto('/webhooks');
  await expect(page.getByText('“Order service” gets no events')).toBeVisible();
  await expect(page.getByText(/every delivery has failed since 2026-12-17/)).toBeVisible();
  await page.getByRole('link', { name: /Order service/ }).click();
  await expect(page.getByText('This endpoint gets no events')).toBeVisible();
  await button(page, 'Resume').click();
  const dialog = page.getByRole('dialog');
  const resumed = sent(page, 'POST', '/resume');
  await dialog.getByRole('button', { name: 'Resume', exact: true }).click();
  expect((await resumed).postDataJSON()).toEqual({ replay_missed: true });
  await expect(dialog.getByRole('status')).toContainText('10,000 missed events are on the way.');
  const rest = sent(page, 'POST', '/replay');
  await button(page, 'Send the next part').click();
  expect((await rest).postDataJSON()).toEqual({
    status: 'missed',
    from: '2026-12-19T08:00:00.000Z',
  });
  await expect(dialog.getByRole('status')).toHaveText('10,250 missed events are on the way.');
  await expect(button(page, 'Send the next part')).toHaveCount(0);
  await button(page, 'Done').click();
  await expect(page.getByText('This endpoint gets no events')).toHaveCount(0);
});

test('an error leads to its request, which is sent again with the missing field', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto('/logs');
  await page.getByRole('radio', { name: 'Errors' }).click();
  await expect(page).toHaveURL(/view=errors/);
  const errors = page.getByRole('table', { name: 'Errors' });
  await expect(errors.getByRole('row', { name: /Missing subject field/ })).toContainText('40');
  await errors.getByRole('button', { name: /^Missing subject field/ }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByText('Production key')).toBeVisible();
  await expect(drawer.locator('pre').filter({ hasText: 'curl -X POST' })).toBeVisible();
  await button(page, 'Send again').click();

  const dialog = page.getByRole('dialog', { name: 'Send this request again' });
  await expect(dialog.getByText('It had 12 characters.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Send again' }).click();
  await expect(dialog.getByText('Enter “html”')).toBeVisible();
  await dialog.getByLabel('html').fill('<p>Hello</p>');
  await dialog.getByRole('button', { name: 'Send again' }).click();
  await expect(dialog.getByRole('alert')).toContainText('It failed again, with 422');
  await expect(dialog.getByRole('alert')).toContainText('Missing subject field.');
  await dialog.getByRole('button', { name: 'Done' }).click();

  await button(page, 'Send again').click();
  await dialog.getByLabel('html').fill('<p>Hello</p>');
  await dialog.getByLabel(/Change other fields/).fill('{"subject": "Hello"}');
  const replayed = sent(page, 'POST', '/replay');
  await dialog.getByRole('button', { name: 'Send again' }).click();
  expect((await replayed).postDataJSON()).toEqual({
    body: { html: '<p>Hello</p>', subject: 'Hello' },
  });
  await expect(dialog.getByText('It worked this time, with 200')).toBeVisible();
  await button(page, 'Open the new request').click();
  await expect(dialog).toHaveCount(0);
  await expect(page).not.toHaveURL(new RegExp(operationsIds.refused));
});

test('a request that may have worked is only repeated on purpose', async ({ page, request }) => {
  await start(page, request);
  await page.goto(`/logs/${operationsIds.unknown}`);
  await button(page, 'Send again').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Send again' }).click();
  await expect(dialog.getByText('It may have worked the first time')).toBeVisible();
  const forced = sent(page, 'POST', '/replay');
  await button(page, 'I checked, send it').click();
  expect((await forced).postDataJSON()).toEqual({ new_idempotency_key: true });
  await expect(dialog.getByText('It worked this time, with 200')).toBeVisible();

  await page.goto(`/logs/${operationsIds.worked}`);
  await button(page, 'Send again').click();
  await dialog.getByRole('button', { name: 'Send again' }).click();
  await expect(dialog.getByText('This request already worked on a later try')).toBeVisible();
  await button(page, 'See the one that worked').click();
  await expect(page).toHaveURL(new RegExp(operationsIds.later));
  await expect(button(page, 'Send again')).toHaveCount(0);

  await page.goto(`/logs/${operationsIds.secret}`);
  await button(page, 'Send again').click();
  await expect(dialog.getByText('Flare cannot send this one')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Send again' })).toHaveCount(0);
});

test('monitoring compares with the time before and names what slows email down', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto('/monitoring?days=7');
  const totals = page.getByRole('group', { name: 'Totals' });
  await expect(totals.getByRole('button', { name: /^Sent/ })).toContainText('25.0%');
  await expect(page.getByText('Changes compare with the 7 days before.')).toBeVisible();

  const busy = page.getByRole('region', { name: 'Busiest hours' });
  await expect(busy).toContainText('Most email goes out on Thursday, 14:00 to 15:00.');
  const opened = page.waitForRequest((call) => call.url().includes('heatmap?metric=opened'));
  await busy.getByRole('radio', { name: 'Opened' }).click();
  await opened;
  await expect(busy).toContainText('People open most on Tuesday, 09:00 to 10:00.');
  await busy.getByText('Show the numbers').click();
  await expect(busy.getByRole('row')).toHaveCount(8);

  const slow = page.getByRole('table', { name: 'Who slows your email down' });
  await expect(slow.locator('tbody tr')).toHaveCount(1);
  await expect(slow.getByRole('row', { name: /outlook\.com/ })).toContainText(
    'The server limits how much email it takes from you right now.',
  );
  await expect(slow).toContainText('267 of 890 emails');

  await page.getByRole('radio', { name: 'Over time' }).click();
  await expect(page.getByRole('application', { name: /^Time to deliver per day/ })).toBeVisible();
});

test('an alert rule is tested on the last seven days while it is written', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto('/alerts');
  await button(page, 'New alert rule').click();
  const verdict = page
    .getByRole('region', { name: 'The last 7 days with this rule' })
    .getByRole('status');
  await expect(verdict).toHaveText(
    'Quiet. It would not have alerted, the value reached 2.4% at most.',
  );
  await page.getByLabel('Alert at (%)').fill('0.5');
  await expect(verdict).toContainText('Noisy. It would have alerted 9 times');
  await expect(page.getByText('and 6 more')).toBeVisible();
  await page.getByRole('combobox', { name: 'Measure', exact: true }).click();
  await page.getByRole('option', { name: 'Emails waiting', exact: true }).click();
  await expect(verdict).toHaveText('It would have alerted once. The value reached 1,300.');
  await expect(page.getByText('this is an estimate')).toBeVisible();
  await button(page, 'Cancel').click();

  await page.getByRole('button', { name: /^Bounces are high/ }).click();
  await expect(page).toHaveURL(/rule=/);
  await expect(verdict).toContainText('It would have alerted once.');
  await button(page, 'Edit rule').click();
  await expect(page.getByLabel('Alert at (%)')).toHaveValue('2');
});

test('the events view tells who or what did each thing', async ({ page, request }) => {
  await start(page, request);
  await page.goto('/activity');
  await page.getByRole('radio', { name: 'Events' }).click();
  const events = page.getByRole('table', { name: 'Events' });
  await expect(events.locator('tbody tr')).toHaveCount(5);
  for (const by of ['Flare', 'Ana Tester', 'API key Production key', 'Automation Welcome series'])
    await expect(events.getByText(by, { exact: true })).toBeVisible();
  await expect(events.getByText('Not recorded')).toBeVisible();
  await events.getByRole('button', { name: /^Email delivery delayed/ }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('link', { name: 'Automation Welcome series' })).toHaveAttribute(
    'href',
    /^\/automations\//,
  );
  await expect(drawer.getByRole('link', { name: 'Open the email' })).toHaveAttribute(
    'href',
    /^\/emails\//,
  );
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: 'Kind of event' }).click();
  await page.getByRole('option', { name: 'Contact', exact: true }).click();
  await expect(page).toHaveURL(/kind=contact/);
  await expect(page.getByText('No event of this kind')).toBeVisible();
});

test('a viewer reads webhooks, errors and rule tests but gets no way to change them', async ({
  page,
  request,
}) => {
  await start(page, request, { viewer: true });
  await page.goto('/webhooks');
  await expect(page.getByText('“Order service” gets no events')).toBeVisible();
  await expect(button(page, 'Resume')).toHaveCount(0);
  await expect(button(page, 'Add endpoint')).toHaveCount(0);
  await page.goto(`/webhooks/${operationsIds.webhook}`);
  await expect(page.getByText('This endpoint gets no events')).toBeVisible();
  await expect(button(page, 'Send test')).toHaveCount(0);
  await page.goto(`/logs/${operationsIds.refused}`);
  await expect(page.getByRole('heading', { name: 'Run it yourself' })).toBeVisible();
  await expect(button(page, 'Send again')).toHaveCount(0);
  await page.goto('/alerts');
  await page.getByRole('button', { name: /^Bounces are high/ }).click();
  await expect(page.getByText('It would have alerted once.')).toBeVisible();
  await expect(button(page, 'Edit rule')).toHaveCount(0);
});

for (const width of [390, 1024, 1440])
  test(`operations pages fit a ${width}px screen`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 });
    await start(page, request);
    for (const path of [
      '/webhooks',
      `/webhooks/${operationsIds.webhook}`,
      '/logs?view=errors',
      `/logs/${operationsIds.refused}`,
      '/monitoring',
      '/metrics',
      '/alerts',
      '/activity?view=events',
    ]) {
      await page.goto(path);
      await expect(
        page.locator('main [data-slot="card"], main [data-slot="data-table"]').first(),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
        path,
      ).toBe(0);
    }
  });

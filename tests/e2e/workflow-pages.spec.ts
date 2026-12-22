import { test, expect, type Page } from '@playwright/test';
import { startInDeveloperView } from './workspace-view';
import { fixtureUrl, webUrl } from './origins';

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
  await expect(steps.getByRole('link', { name: 'Connect a provider for SMS' })).toHaveAttribute(
    'href',
    '/integrations?channel=sms',
  );
  await steps.getByRole('button', { name: /^Retry/ }).click();
  await expect(steps).toContainText('Sent: Email.');
  await expect(steps.getByRole('button', { name: /^Retry/ })).toHaveCount(0);
});

test('the activity feed finds the runs of one person', async ({ page, request }) => {
  await request.post(`${fixtureUrl}/fixtures/activity`);
  await login(page);
  await page.goto('/activity?view=people&workflow=progress-fixture&subscriber=nobody');
  await expect(page.getByText('No run matches', { exact: true })).toBeVisible();
  await expect(page.getByText('browser-inbox-reader')).toHaveCount(0);
  await page.goto(
    '/activity?view=people&workflow=progress-fixture&subscriber=browser-inbox-reader',
  );
  await expect(page.getByRole('row').filter({ hasText: 'browser-inbox-reader' })).toHaveCount(3);
  await page.getByRole('row').filter({ hasText: 'Failed' }).getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: 'What happened' })).toBeVisible();
});

test('the filters of the activity feed are in the address and a run leads to its trigger', async ({
  page,
  request,
}) => {
  const fixture = await (await request.post(`${fixtureUrl}/fixtures/activity`)).json();
  await login(page);
  await page.goto('/activity');
  await page.getByRole('radio', { name: 'People' }).click();
  await page.getByRole('combobox', { name: 'Status' }).click();
  await page.getByRole('option', { name: 'Failed', exact: true }).click();
  await page.getByRole('combobox', { name: 'Channel' }).click();
  await page.getByRole('option', { name: 'SMS', exact: true }).click();
  await expect(page).toHaveURL(/view=people&status=failed&channel=sms/);
  const rows = page.getByRole('table', { name: 'Runs' }).locator('tbody tr');
  await expect(rows).toHaveCount(1);
  await rows.getByRole('link').first().click();
  await page.getByRole('link', { name: 'Open the trigger' }).click();
  await expect(page).toHaveURL(new RegExp(`/activity/${fixture.failed}$`));
  await page.getByRole('button', { name: 'Run again', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const sent = page.waitForRequest((call) => call.url().endsWith('/api/events/trigger'));
  await dialog.getByRole('button', { name: 'Run it again', exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({
    name: 'progress-fixture',
    to: ['browser-inbox-reader'],
  });
});

test('the workflow list says how often each one ran and failed', async ({ page, request }) => {
  await request.post(`${fixtureUrl}/fixtures/activity`);
  await login(page);
  await page.request.post('/api/workflows', {
    headers,
    data: {
      workflowId: 'progress-fixture',
      name: 'Progress',
      steps: [{ stepId: 'text', name: 'Text', type: 'sms', controlValues: { body: 'Hello' } }],
    },
  });
  await page.goto('/workflows');
  const row = page.getByRole('row', { name: /Progress/ });
  await expect(row).toContainText('3 runs');
  await expect(row).toContainText('1 failed');
  await expect(row.getByRole('link', { name: 'No SMS provider' })).toHaveAttribute(
    'href',
    '/integrations?channel=sms',
  );
});

test('people are put in a topic from the list of subscribers', async ({ page }) => {
  await login(page);
  await seed(page, ['ada', 'felix'], ['releases']);
  await page.goto('/subscribers?q=example.test');
  const table = page.getByRole('table', { name: 'Subscribers' });
  await table.getByRole('checkbox', { name: /ada/ }).click();
  await table.getByRole('checkbox', { name: /felix/ }).click();
  await page.getByRole('button', { name: 'Add to a topic', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox').click();
  await page.getByRole('option', { name: 'releases' }).click();
  await dialog.getByRole('button', { name: /^Add/ }).click();
  await expect(dialog).toBeHidden();
  await page.goto('/subscribers?topic=releases');
  await expect(table.locator('tbody tr')).toHaveCount(2);
});

test('an integration says what needs it and what stops when it is off', async ({ page }) => {
  await login(page);
  const text = (workflowId: string, active: boolean) =>
    page.request.post('/api/workflows', {
      headers,
      data: {
        workflowId,
        name: workflowId,
        active,
        steps: [{ stepId: 'text', name: 'Text', type: 'sms', controlValues: { body: 'Hello' } }],
      },
    });
  await text('sign-in-code', true);
  await text('old-code', false);
  const made = await page.request.post('/api/integrations', {
    headers,
    data: {
      identifier: 'twilio',
      name: 'Twilio',
      provider: 'twilio',
      channel: 'sms',
      credentials: { accountSid: 'AC-fixture', token: 'good-token', from: '+15550100' },
      primary: false,
    },
  });
  expect(made.status()).toBe(201);
  const { id } = await made.json();
  await page.goto(`/integrations?integration=${id}`);
  const drawer = page.getByRole('dialog', { name: 'Twilio', exact: true });
  await expect(drawer.getByRole('link', { name: 'sign-in-code' })).toHaveAttribute(
    'href',
    '/workflows/sign-in-code',
  );
  await expect(drawer).not.toContainText('old-code');
  await drawer.getByRole('button', { name: 'Switch off', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('The SMS steps in 1 workflow fail');
  const sent = page.waitForRequest((request) => request.method() === 'PATCH');
  await confirm.getByRole('button', { name: 'Switch it off', exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({ active: false });
  await expect(drawer.getByRole('button', { name: 'Switch on', exact: true })).toBeVisible();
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

const headers = { Origin: webUrl };
async function seed(page: Page, ids: string[], topics: string[] = []) {
  const people = await page.request.post('/api/platform/subscribers/batch', {
    headers,
    data: { subscribers: ids.map((id) => ({ subscriber_id: id, email: `${id}@example.test` })) },
  });
  expect(people.status()).toBe(200);
  for (const key of topics) {
    const made = await page.request.post('/api/topics', { headers, data: { key, name: key } });
    expect(made.status()).toBe(201);
  }
}

test('finds the people in a topic and those who turned a channel off', async ({ page }) => {
  await login(page);
  await seed(page, ['ada', 'felix'], ['releases']);
  await page.request.post('/api/platform/topics/releases/subscribers/batch', {
    headers,
    data: { subscribers: [{ subscriber_id: 'ada' }] },
  });
  await page.goto('/subscribers');
  const table = page.getByRole('table', { name: 'Subscribers' });
  await expect(table.getByRole('row').filter({ hasText: '@example.test' })).toHaveCount(3);
  await page.getByRole('combobox', { name: 'Topic' }).click();
  await page.getByRole('option', { name: 'releases' }).click();
  await expect(page).toHaveURL(/topic=releases/);
  await expect(table.getByRole('row').filter({ hasText: '@example.test' })).toHaveCount(1);
  await expect(table).toContainText('ada@example.test');
  await page.getByRole('combobox', { name: 'Turned off' }).click();
  await page.getByRole('option', { name: 'Turned SMS off' }).click();
  await expect(page.getByText('Nobody matches', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show everyone' }).click();
  await expect(table.getByRole('row').filter({ hasText: '@example.test' })).toHaveCount(3);
});

test('edits only what changed on a person and says what a deletion removes', async ({ page }) => {
  await login(page);
  await seed(page, ['ada']);
  await page.goto('/subscribers/ada');
  await page.getByRole('button', { name: 'Edit profile', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit profile', exact: true });
  await dialog.getByLabel('First name').fill('Ada');
  await dialog.getByLabel('Email address').fill('');
  await dialog.getByLabel('Custom data').fill('{"plan": "pro"}');
  const sent = page.waitForRequest((request) => request.method() === 'PATCH');
  await dialog.getByRole('button', { name: 'Save profile', exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({
    first_name: 'Ada',
    email: null,
    data: { plan: 'pro' },
  });
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Ada', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Delete person', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('the messages in their inbox');
  await expect(confirm).toContainText('emails already sent');
  await confirm.getByRole('button', { name: 'Delete person', exact: true }).click();
  await expect(page).toHaveURL(/\/subscribers$/);
  await expect(page.getByRole('row').filter({ hasText: 'ada' })).toHaveCount(0);
});

test('shows the runs of a person and changes their topics', async ({ page, request }) => {
  await request.post(`${fixtureUrl}/fixtures/activity`);
  await login(page);
  await seed(page, [], ['releases']);
  await page.goto('/subscribers/browser-inbox-reader');
  const runs = page.getByRole('region', { name: 'Runs', exact: true });
  await expect(runs.getByRole('listitem')).toHaveCount(4);
  await runs.getByRole('combobox', { name: 'Status of the runs' }).click();
  await page.getByRole('option', { name: 'Failed' }).click();
  await expect(runs.getByRole('listitem')).toHaveCount(1);
  const topics = page.getByRole('region', { name: 'Topics', exact: true });
  await expect(topics).toContainText('They are in no topic.');
  await topics.getByRole('combobox', { name: 'Topic to add them to' }).click();
  await page.getByRole('option', { name: 'releases' }).click();
  await topics.getByRole('button', { name: 'Add', exact: true }).click();
  await topics.getByRole('button', { name: 'Take out of releases' }).click();
  await expect(topics).toContainText('They are in no topic.');
});

test('creates a topic, adds people, names the refused one and takes people out', async ({
  page,
}) => {
  await login(page);
  await seed(page, ['ada', 'felix']);
  await page.goto('/topics');
  await page.getByRole('button', { name: 'Create topic', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Release notes');
  await expect(dialog.getByLabel('Key')).toHaveValue('release-notes');
  await dialog.getByRole('button', { name: 'Create topic', exact: true }).click();
  await expect(page).toHaveURL(/\/topics\/release-notes$/);
  await page.getByRole('button', { name: 'Add people', exact: true }).first().click();
  await dialog.getByRole('textbox', { name: 'Subscriber IDs' }).fill('ada felix nobody');
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Add 3 people', exact: true }).click();
  await expect(dialog.getByRole('list', { name: 'Rows that were refused' })).toContainText(
    'There is no subscriber',
  );
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const members = page.getByRole('table', { name: 'People in this topic' });
  await expect(members.getByRole('row').filter({ hasText: '@example.test' })).toHaveCount(2);
  await members.getByRole('checkbox', { name: /ada/ }).click();
  await page.getByRole('button', { name: 'Take out', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Take out', exact: true })
    .click();
  await expect(members.getByRole('row').filter({ hasText: '@example.test' })).toHaveCount(1);
  await expect(members).toContainText('felix@example.test');
});

test('renames and deletes a topic', async ({ page }) => {
  await login(page);
  await seed(page, [], ['releases']);
  await page.goto('/topics');
  await page.getByRole('row').filter({ hasText: 'releases' }).getByRole('link').first().click();
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename topic', exact: true });
  await dialog.getByLabel('Name').fill('Product releases');
  await dialog.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Product releases', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Delete topic', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Delete topic', exact: true })
    .click();
  await expect(page).toHaveURL(/\/topics$/);
  await expect(page.getByText('Product releases', { exact: true })).toHaveCount(0);
});

test('tests an integration, shows the refusal and replaces one credential', async ({ page }) => {
  await login(page);
  const made = await page.request.post('/api/integrations', {
    headers,
    data: {
      identifier: 'twilio',
      name: 'Twilio',
      provider: 'twilio',
      channel: 'sms',
      credentials: { accountSid: 'AC-fixture', token: 'bad-token', from: '+15550100' },
      primary: true,
    },
  });
  expect(made.status()).toBe(201);
  await page.goto('/integrations');
  await page.getByRole('button', { name: 'Send a test through Twilio' }).click();
  const test = page.getByRole('dialog', { name: 'Test Twilio', exact: true });
  await expect(test).toContainText('This sends one real message');
  await test.getByRole('button', { name: 'Send the test', exact: true }).click();
  await expect(test).toContainText('Enter the phone number.');
  const number = test.getByLabel('Phone number');
  await number.fill('0102');
  await test.getByRole('button', { name: 'Send the test', exact: true }).click();
  await expect(test).toContainText('the country code and the number, without spaces');
  await expect(number).toHaveAttribute('aria-invalid', 'true');
  await expect(number).toBeFocused();
  await expect(test).not.toContainText('The test was not accepted');
  await number.fill('+2250102030405');
  await expect(number).not.toHaveAttribute('aria-invalid', 'true');
  await test.getByRole('button', { name: 'Send the test', exact: true }).click();
  await expect(test.getByRole('alert')).toContainText('Twilio says: Authenticate');
  await expect(test).toContainText('Twilio answered with status 401 in 182 ms');
  await expect(test).toContainText('Authenticate');
  await test.getByRole('button', { name: 'Change credentials', exact: true }).click();
  const change = page.getByRole('dialog', {
    name: 'Change the credentials of Twilio',
    exact: true,
  });
  await expect(change.getByText('Has a value')).toHaveCount(3);
  await expect(change.getByRole('textbox')).toHaveCount(0);
  await change.getByRole('button', { name: 'Replace the auth token' }).click();
  await change.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(change).toContainText('Enter the new auth token, or keep the saved one.');
  await change.getByLabel('Auth token', { exact: true }).fill('good-token');
  const sent = page.waitForRequest((request) => request.method() === 'PATCH');
  await change.getByRole('button', { name: 'Save changes', exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({ credentials: { token: 'good-token' } });
  await expect(change).toBeHidden();
  await expect(
    page.getByText('Credentials it has now: Account SID, Auth token, Sender.'),
  ).not.toHaveCount(0);
  await page.getByRole('button', { name: 'Send a test through Twilio' }).click();
  await expect(test.getByRole('alert')).toHaveCount(0);
  await test.getByLabel('Phone number').fill('+2250102030405');
  await test.getByRole('button', { name: 'Send the test', exact: true }).click();
  await expect(test).toContainText('Twilio accepted the message');
});

test('an optional credential can be removed and a missing one is not asked for', async ({
  page,
}) => {
  await login(page);
  const made = await page.request.post('/api/integrations', {
    headers,
    data: {
      identifier: 'slack',
      name: 'Slack',
      provider: 'slack',
      channel: 'chat',
      credentials: { webhookUrl: 'https://hooks.example.test/services/one' },
      primary: false,
    },
  });
  expect(made.status()).toBe(201);
  await page.goto('/integrations');
  const change = page.getByRole('dialog', { name: 'Change Slack', exact: true });
  const open = async () => {
    await page.getByRole('button', { name: 'More for Slack' }).click();
    await page.getByRole('menuitem', { name: 'Change' }).click();
    await change.getByRole('button', { name: /^Credentials/ }).click();
  };
  await open();
  await change.getByRole('button', { name: 'Remove the webhook address' }).click();
  await expect(change).toContainText('Removed when you save');
  const sent = page.waitForRequest((request) => request.method() === 'PATCH');
  await change.getByRole('button', { name: 'Save changes', exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({ credentials: { webhookUrl: null } });
  await expect(change).toBeHidden();
  await open();
  await expect(change.getByText('Optional')).toBeVisible();
  await change.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(change).toBeHidden();
});

test('topics are searched on the server and narrow the subscribers', async ({ page }) => {
  await login(page);
  await seed(page, ['ada', 'felix'], ['releases', 'incidents']);
  await page.request.post('/api/platform/topics/incidents/subscribers/batch', {
    headers,
    data: { subscribers: [{ subscriber_id: 'ada', action: 'add' }] },
  });
  await page.goto('/topics');
  const rows = page.getByRole('table', { name: 'Topics' }).locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await page.getByRole('searchbox', { name: 'Search topics' }).fill('incid');
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(/q=incid/);
  await page.getByRole('searchbox', { name: 'Search topics' }).fill('nothing');
  await expect(page.getByText('No topic matches')).toBeVisible();
  await page.goto('/topics/incident');
  await expect(page.getByText('There is no topic with this key')).toBeVisible();
  await page.goto('/subscribers');
  const topic = page.getByRole('combobox', { name: 'Topic', exact: true });
  await topic.fill('incid');
  await page.getByRole('option', { name: 'incidents' }).click();
  await expect(page).toHaveURL(/topic=incidents/);
  const people = page.getByRole('table', { name: 'Subscribers' }).locator('tbody tr');
  await expect(people).toHaveCount(1);
  await expect(people.first()).toContainText('ada');
  await page.reload();
  await expect(topic).toHaveValue('incidents');
  await topic.click();
  await page.getByRole('option', { name: 'Topic: any' }).click();
  await expect(page).not.toHaveURL(/topic=/);
});

test('the runs of an automation say where people wait and find an address', async ({ page }) => {
  await login(page);
  const made = await page.request.post('/api/automations', {
    headers,
    data: {
      name: 'Welcome',
      identifier: 'welcome',
      enabled: true,
      definition: {
        trigger: 'signed_up',
        entry: 'pause',
        steps: [{ id: 'pause', name: 'Give them a moment', type: 'wait', seconds: 60, next: null }],
      },
    },
  });
  expect(made.ok()).toBe(true);
  const { id } = await made.json();
  await page.request.patch(`/api/automations/${id}`, { headers, data: { enabled: true } });
  await page.request.post('/api/automation-events', {
    headers,
    data: { name: 'signed_up', contact_id: 'one', payload: {} },
  });
  await page.goto(`/automations/${id}?tab=runs`);
  const rows = page.getByRole('table', { name: 'Runs of this automation' }).locator('tbody tr');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(/Give them a moment, until /);
  await page.getByRole('searchbox', { name: 'Find an address' }).fill('nobody');
  await expect(page.getByText('No run matches')).toBeVisible();
  await page.getByRole('button', { name: 'Show all runs' }).click();
  await expect(rows).toHaveCount(1);
});

test('the activity says when a contact did it', async ({ page, request }) => {
  await request.post(`${fixtureUrl}/fixtures/platform`, { data: {} });
  await login(page);
  await page.goto('/activity?view=events');
  const events = page.getByRole('table', { name: 'Events' });
  await expect(events.getByText('The contact', { exact: true })).toBeVisible();
  await expect(events.getByText('Flare', { exact: true })).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test('the row that opened a panel gets the focus back', async ({ page }) => {
    await login(page);
    const made = await page.request.post('/api/contact-properties', {
      headers,
      data: { name: 'city', type: 'string', fallback: null },
    });
    expect(made.ok()).toBe(true);
    await page.goto('/audience/properties');
    const row = page.locator('[data-row-open]').filter({ hasText: 'city' });
    await row.tap();
    const panel = page.getByRole('dialog', { name: 'Edit field', exact: true });
    await panel.getByRole('button', { name: 'Close', exact: true }).tap();
    await expect(panel).toBeHidden();
    await expect(row).toBeFocused();
  });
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

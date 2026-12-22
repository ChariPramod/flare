import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { expect, test, type APIRequestContext, type Download, type Page } from '@playwright/test';
import { fixtureUrl, webUrl } from './origins';
import { platformIds } from './platform-fixture.js';
import { sendingIds } from './sending-fixture.js';
import { startInDeveloperView } from './workspace-view';

async function start(page: Page, request: APIRequestContext, options = {}) {
  await request.post(`${fixtureUrl}/fixtures/platform`, { data: options });
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/overview$/);
}
const post = (page: Page, path: string, data: unknown) =>
  page.request.post(`/api/${path}`, {
    headers: { Origin: webUrl, 'Idempotency-Key': crypto.randomUUID() },
    data,
  });
const sentTo = (page: Page, path: string, method = 'POST') =>
  page.waitForRequest(
    (sent) => sent.method() === method && new URL(sent.url()).pathname === `/api/platform/${path}`,
  );
const toasts = (page: Page) => page.getByRole('region', { name: 'Notifications' });
const textOf = async (file: Download) => readFile(await file.path(), 'utf8');

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

test('chosen emails are canceled, then sent again, and a filter reaches every match', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/email-pagination`, { data: { count: 30 } });
  await start(page, request);
  await page.goto('/emails');
  const table = page.getByRole('table', { name: 'Emails', exact: true });
  await expect(table.locator('tbody tr')).toHaveCount(25);
  await table.getByRole('checkbox', { name: /Page fixture 30/ }).click();
  await table.getByRole('checkbox', { name: /Page fixture 29/ }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Cancel 2 emails?');
  const canceled = sentTo(page, 'emails/cancel');
  await dialog.getByRole('button', { name: 'Cancel emails', exact: true }).click();
  expect((await canceled).postDataJSON().ids).toHaveLength(2);
  await expect(toasts(page).getByText('2 emails canceled')).toBeVisible();
  await expect(table.getByRole('row', { name: /Page fixture 30/ })).toContainText('Canceled');

  await table.getByRole('checkbox', { name: /Page fixture 30/ }).click();
  await page.getByRole('button', { name: 'Send again', exact: true }).click();
  await expect(dialog).toContainText('Send 1 email again?');
  await dialog.getByRole('button', { name: 'Send again', exact: true }).click();
  await expect(toasts(page).getByText('1 email sent again')).toBeVisible();

  await page.goto('/emails?status=queued');
  await expect(table.locator('tbody tr')).toHaveCount(25);
  await table.locator('thead').getByRole('checkbox').click();
  await page.getByRole('button', { name: /^Select all 28/ }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toContainText('Cancel 28 emails?');
  const all = sentTo(page, 'emails/cancel');
  await dialog.getByRole('button', { name: 'Cancel emails', exact: true }).click();
  expect((await all).postDataJSON().filter).toEqual({ status: 'queued' });
  await expect(toasts(page).getByText('28 emails canceled')).toBeVisible();
});

test('the export has the filters of the list', async ({ page, request }) => {
  await request.post(`${fixtureUrl}/fixtures/email-pagination`, { data: { count: 3 } });
  await start(page, request);
  await page.goto('/emails?status=queued');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const asked = sentTo(page, 'emails/export', 'GET');
  const saved = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /Matching emails as CSV/ }).click();
  const params = new URL((await asked).url()).searchParams;
  expect(Object.fromEntries(params)).toEqual({ status: 'queued', format: 'csv' });
  const file = await saved;
  expect(file.suggestedFilename()).toBe('emails.csv');
  expect(await textOf(file)).toContain('Page fixture 03');
});

test('an email can be shared with a link that ends, and sent again to someone else', async ({
  page,
  request,
}) => {
  await start(page, request);
  const sent = await post(page, 'emails', {
    from: 'hello@mail.acme.test',
    to: ['reader@example.test'],
    subject: 'Your invoice',
    text: 'Here it is.',
  });
  const { id } = await sent.json();
  await page.goto(`/emails/${id}`);
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const shared = sentTo(page, `emails/${id}/share`);
  await dialog.getByRole('radio', { name: '2 days' }).last().click();
  await dialog.getByRole('button', { name: 'Create link', exact: true }).click();
  expect((await shared).postDataJSON()).toEqual({ expires_in: '48 hours' });
  await expect(dialog.getByLabel('Link to the email')).toContainText(`/shared/emails/${id}`);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Send again', exact: true }).click();
  await dialog.getByRole('button', { name: /^Remove reader@example.test/ }).click();
  await dialog.getByRole('textbox').fill('other@example.test');
  await page.keyboard.press('Enter');
  const again = sentTo(page, `emails/${id}/resend`);
  await dialog.getByRole('button', { name: 'Send again', exact: true }).click();
  expect((await again).postDataJSON()).toEqual({ to: ['other@example.test'] });
  await expect(page).not.toHaveURL(new RegExp(id));
  await expect(page.getByRole('main')).toContainText('other@example.test');
});

test('a filter stays with the email that is opened, and the next one is a key away', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/email-pagination`, { data: { count: 3 } });
  await start(page, request);
  await page.goto('/emails?status=queued');
  await page.getByRole('link', { name: /Page fixture 03/ }).click();
  await expect(page.getByRole('heading', { name: 'Page fixture 03', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to the filtered list' })).toHaveAttribute(
    'href',
    '/emails?status=queued',
  );
  await expect(page.getByRole('button', { name: 'Older email' })).toBeEnabled();
  await page.keyboard.press('j');
  await expect(page.getByRole('heading', { name: 'Page fixture 02', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\?status=queued$/);
});

test('one press shows the emails with a problem', async ({ page, request }) => {
  await start(page, request);
  await page.goto('/emails');
  const asked = page.waitForRequest((sent) => {
    const url = new URL(sent.url());
    return (
      url.pathname === '/api/platform/emails' &&
      url.searchParams.get('status') === 'bounced,complained,failed,suppressed,delivery_delayed'
    );
  });
  await page
    .getByRole('group', { name: 'Show', exact: true })
    .getByText('Problems', { exact: true })
    .click();
  await asked;
  await expect(page).toHaveURL(/status=bounced%2Ccomplained/);
});

test('an email can be written again and shown as code', async ({ page, request }) => {
  await start(page, request);
  const sent = await post(page, 'emails', {
    from: 'hello@mail.acme.test',
    to: ['reader@example.test'],
    subject: 'Your invoice',
    text: 'Here it is.',
    tags: [{ name: 'category', value: 'invoice' }],
  });
  const { id } = await sent.json();
  await page.goto(`/emails/${id}`);
  await expect(
    page.getByRole('main').getByRole('link', { name: 'invoice', exact: true }),
  ).toHaveAttribute('href', '/emails?tag=category%3Ainvoice');
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Use as a new email', exact: true }).click();
  const dialog = page.getByRole('dialog').first();
  await expect(dialog.getByLabel('Subject', { exact: true })).toHaveValue('Your invoice');
  await expect(dialog.getByLabel('Tags', { exact: true })).toHaveValue('category:invoice');
  await dialog.getByRole('button', { name: 'Show as code', exact: true }).click();
  const code = page.getByRole('region', { name: 'ts code' });
  await expect(code).toContainText('"subject": "Your invoice"');
  await expect(code).toContainText('FLARE_API_KEY');
});

test('the composer checks an email before it is sent', async ({ page, request }) => {
  await start(page, request);
  await page.goto('/emails');
  await page.getByRole('button', { name: 'Send email', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('From', { exact: true }).fill('hello@mail.acme.test');
  await dialog.getByLabel('To', { exact: true }).fill('gone@acme.test, reader@example.test');
  await dialog.getByLabel('Subject', { exact: true }).fill('Hi');
  await dialog.getByLabel('Message body', { exact: true }).fill('<p>Hello</p>');
  await dialog.getByRole('button', { name: 'Check first', exact: true }).click();
  const result = dialog.getByRole('region', { name: 'Email check' });
  await expect(result).toContainText('62 out of 100');
  await expect(result).toContainText('What to do: Say what the email is about.');
  await expect(result).toContainText('1 of 2 recipients will not get it');
  await dialog.getByLabel('Subject', { exact: true }).fill('Your invoice for December');
  await expect(result).toHaveCount(0);
});

test('suppressions are filtered, added, imported, exported and removed', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto('/suppressions');
  const table = page.getByRole('table', { name: 'Suppressions', exact: true });
  await expect(table.locator('tbody tr')).toHaveCount(3);
  const bounced = table.getByRole('row', { name: /gone@acme.test/ });
  await expect(bounced).toContainText('Hard bounce');
  await expect(bounced.getByRole('link', { name: 'See the email' })).toHaveAttribute(
    'href',
    `/emails/${platformIds.bouncedEmail}`,
  );
  await expect(
    table.getByRole('button', { name: 'Remove suppression for angry@acme.test' }),
  ).toHaveCount(0);

  await page.getByRole('button', { name: 'Add addresses', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('one@acme.test, two@acme.test');
  await dialog.getByRole('button', { name: 'Suppress 2 addresses', exact: true }).click();
  await expect(table.locator('tbody tr')).toHaveCount(5);

  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'old.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('email\nold@acme.test\nnobody\n'),
  });
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(dialog).toContainText('1 address added');
  await expect(dialog.getByRole('list', { name: 'Rows left out' })).toContainText('Line 3:');
  await page.keyboard.press('Escape');
  await expect(table.locator('tbody tr')).toHaveCount(6);

  await table.locator('thead').getByRole('checkbox').click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Remove suppressions', exact: true })
    .click();
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table).toContainText('angry@acme.test');

  await page.goto('/suppressions?reason=complaint');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const saved = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /as CSV/ }).click();
  expect(await textOf(await saved)).toBe('email,reason\nangry@acme.test,complaint\n');
});

test('a blocked address says why, what caused it and what removing it does', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto('/suppressions?address=gone%40acme.test');
  const drawer = page.getByRole('dialog', { name: 'gone@acme.test' });
  await expect(drawer).toContainText('said that it cannot deliver to this address');
  await expect(
    drawer.locator(`a[href="/emails/${platformIds.bouncedEmail}"]`).first(),
  ).toBeVisible();
  await drawer.getByRole('button', { name: 'Remove suppression', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: /^Remove/ })
    .click();
  await expect(
    page
      .getByRole('table', { name: 'Suppressions', exact: true })
      .getByRole('row', { name: /gone@acme.test/ }),
  ).toHaveCount(0);

  await page.goto('/suppressions?address=angry%40acme.test');
  const kept = page.getByRole('dialog', { name: 'angry@acme.test' });
  await expect(kept).toContainText('You cannot remove this one');
  await expect(kept.getByRole('button', { name: 'Remove suppression' })).toHaveCount(0);

  await page.goto('/suppressions?address=fine%40acme.test');
  await expect(page.getByRole('dialog', { name: 'fine@acme.test' })).toContainText(
    'This address is not blocked',
  );
});

test('the test inbox gives code that waits for an email', async ({ page, request }) => {
  await start(page, request);
  await page.goto('/test-inbox');
  await page.getByRole('button', { name: 'Use it in a test', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('region', { name: 'ts code' })).toContainText('/test-inbox/wait');
  await dialog.getByRole('tab', { name: 'cURL', exact: true }).click();
  await expect(dialog.getByRole('region', { name: 'bash code' })).toContainText('curl -G');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Send to bounced@flare.test', exact: true }).click();
  await expect(dialog.getByLabel('To', { exact: true })).toHaveValue('bounced@flare.test');
});

test('a wrong record shows what it should be, and the records can be handed over', async ({
  page,
  request,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await start(page, request);
  await page.goto(`/domains/${platformIds.domain}`);
  const records = page.getByRole('region', { name: 'DNS records', exact: true });
  const wrong = records
    .getByRole('list', { name: 'Records to fix' })
    .getByRole('listitem')
    .filter({ hasText: 'SPF TXT' });
  await expect(wrong).toContainText('Replace the value');
  await expect(wrong).toContainText(
    'Should be: v=spf1 include:_spf.google.com include:spf.flare.test ~all',
  );
  await expect(records).toContainText('Your DNS is at Cloudflare');
  await records.getByRole('button', { name: 'Share records', exact: true }).click();
  await page.getByRole('menuitem', { name: /Copy instructions/ }).click();
  await expect(toasts(page).getByText('Instructions copied')).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('please add these DNS records for mail.acme.test at Cloudflare');
  expect(copied).toContain('Value: v=spf1 include:_spf.google.com include:spf.flare.test ~all');
  await records.getByRole('button', { name: 'Share records', exact: true }).click();
  const saved = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /Download zone file/ }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toBe('mail.acme.test.zone');
  expect(await textOf(file)).toContain('$ORIGIN acme.test.');
});

test('a domain another organization holds can be claimed with a record', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.goto('/domains');
  await page.getByRole('button', { name: 'Add domain', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').first().fill(sendingIds.takenDomain);
  await dialog.getByRole('button', { name: 'Add domain', exact: true }).click();
  await expect(dialog).toContainText('Another organization already uses this domain');
  await dialog.getByRole('button', { name: 'Claim this domain', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(platformIds.domain));
  const claim = page.getByRole('region', { name: 'Domain claim', exact: true });
  await expect(claim).toContainText(`_flare-claim.${sendingIds.takenDomain}`);
  await claim.getByRole('button', { name: 'Check now', exact: true }).click();
  await expect(claim).toContainText('No TXT record exists there yet.');
  await claim.getByRole('button', { name: 'Check now', exact: true }).click();
  await expect(claim).toContainText('Your proof is in place');
  await expect(claim).toContainText('less than 72 hours ago');
});

test('DMARC reports say who sends as the domain and what to do next', async ({ page, request }) => {
  await start(page, request);
  await page.goto(`/domains/${platformIds.domain}`);
  await page.getByRole('button', { name: 'Verify DNS records', exact: true }).click();
  const reports = page
    .getByRole('region', { name: 'Who sends as this domain', exact: true })
    .first();
  await expect(reports.getByRole('heading', { name: 'No report yet' })).toBeVisible();
  await expect(reports).toContainText('rua=mailto:dmarc@send.mail.acme.test');
  await reports.getByRole('button', { name: 'Upload a report', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'google.com.xml.gz',
    mimeType: 'application/gzip',
    buffer: gzipSync('<?xml version="1.0"?><feedback></feedback>'),
  });
  await dialog.getByRole('button', { name: 'Add report', exact: true }).click();
  await expect(dialog).toContainText('Report from google.com added');
  await page.keyboard.press('Escape');
  await expect(reports).toContainText('Find out who fails first');
  await expect(reports).toContainText('1,000 emails in 1 report, 90% pass.');
  const failing = reports.getByRole('row', { name: /mailer.example.net/ });
  await expect(failing).toContainText('Fails');
  await expect(failing).toContainText('40 refused');
  await expect(failing).toContainText('set up DKIM for mail.acme.test there');
});

test('a forwarding rule is created, tested, switched off and deleted', async ({
  page,
  request,
}) => {
  await start(page, request);
  await page.request.patch(`/api/domains/${platformIds.domain}`, {
    headers: { Origin: webUrl },
    data: { receiving: true },
  });
  await page.goto('/inbound');
  const rules = page.getByRole('table', { name: 'Forwarding rules', exact: true });
  await expect(rules.getByRole('row', { name: /support@mail.acme.test/ })).toContainText(
    'team@acme.test',
  );
  await page.getByRole('button', { name: 'Add forwarding rule', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Sent to', { exact: true }).fill('ticket-*');
  await dialog.getByRole('radio', { name: 'A webhook' }).last().click();
  await dialog.getByRole('combobox', { name: 'Webhook', exact: true }).click();
  await page.getByRole('option', { name: /^Order service orders\.acme\.test/ }).click();
  const created = sentTo(page, 'emails/receiving/rules');
  await dialog.getByRole('button', { name: 'Create rule', exact: true }).click();
  expect((await created).postDataJSON()).toEqual({
    recipient: 'ticket-*@mail.acme.test',
    webhook_id: sendingIds.webhook,
  });
  await expect(rules.getByRole('row', { name: /ticket-/ })).toContainText('Order service');

  await page.getByRole('button', { name: 'Actions for support@mail.acme.test' }).click();
  await page.getByRole('menuitem', { name: 'Test rule', exact: true }).click();
  await dialog.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('The rule runs');
  await dialog.getByLabel('To', { exact: true }).fill('sales@mail.acme.test');
  await expect(dialog.getByRole('status')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('The rule does not run');
  await expect(dialog.getByRole('list', { name: 'Conditions' })).toContainText(
    'It was sent to sales@mail.acme.test, and the rule is for support@mail.acme.test.',
  );
  await page.keyboard.press('Escape');

  const own = rules.getByRole('row', { name: /support@mail.acme.test/ });
  await own.getByRole('switch').click();
  await expect(own).toContainText('Disabled');
  await page.getByRole('button', { name: 'Actions for support@mail.acme.test' }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete rule' }).click();
  await expect(own).toHaveCount(0);
});

test('a rule opens from its own address', async ({ page, request }) => {
  await start(page, request);
  await page.goto(`/inbound?rule=${sendingIds.rule}`);
  const drawer = page.getByRole('dialog', { name: 'support@mail.acme.test' });
  await expect(drawer).toContainText('team@acme.test');
  await expect(drawer.getByRole('button', { name: 'Test rule', exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL(/\/inbound$/);
  await page.goto('/inbound?rule=00000000-0000-4000-8000-000000000404');
  await expect(page.getByRole('dialog')).toContainText('This rule is gone');
});

test('a refused rule keeps the form and says why', async ({ page, request }) => {
  await start(page, request);
  await page.request.patch(`/api/domains/${platformIds.domain}`, {
    headers: { Origin: webUrl },
    data: { receiving: true },
  });
  await page.goto('/inbound');
  await page.getByRole('button', { name: 'Add forwarding rule', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Destinations' }).fill('team@acme.test');
  await page.keyboard.press('Enter');
  await dialog.getByLabel('Forward as', { exact: true }).fill('desk@elsewhere.test');
  await dialog.getByRole('button', { name: 'Create rule', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('on a domain you have verified');
  await expect(dialog.getByLabel('Forward as', { exact: true })).toHaveValue('desk@elsewhere.test');
});

test('a simulated email opens and can be answered', async ({ page, request }) => {
  await start(page, request);
  await page.goto('/inbound');
  await page.getByRole('button', { name: 'Simulate email', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const simulated = sentTo(page, 'emails/receiving/simulate');
  await dialog.getByRole('button', { name: 'Receive it', exact: true }).click();
  expect((await simulated).postDataJSON().to).toBe('support@mail.acme.test');
  await expect(page).toHaveURL(new RegExp(`/inbound/${sendingIds.received}$`));
  const main = page.getByRole('main');
  await expect(main).toContainText('(simulated)');
  await expect(main).toContainText('Be careful with this message');

  await page.getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(dialog).toContainText('Reply to Ada <sender@example.test>');
  await dialog.getByLabel('Message', { exact: true }).fill('It is on its way.');
  await dialog.getByRole('checkbox', { name: 'Reply to everyone' }).click();
  const reply = sentTo(page, `emails/receiving/${sendingIds.received}/reply`);
  await dialog.getByRole('button', { name: 'Send reply', exact: true }).click();
  expect((await reply).postDataJSON()).toEqual({ text: 'It is on its way.', reply_all: true });
  await expect(toasts(page).getByText('Reply sent')).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

test('a viewer reads the same pages without the actions that change something', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/email-pagination`, { data: { count: 2 } });
  await start(page, request, { viewer: true });
  await page.goto('/emails');
  await expect(page.getByRole('table', { name: 'Emails' }).locator('tbody tr')).toHaveCount(3);
  await expect(page.getByRole('main').getByRole('checkbox')).toHaveCount(0);
  await page.goto('/suppressions');
  await expect(page.getByText('gone@acme.test')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Remove suppression/ })).toHaveCount(0);
  await page.goto('/inbound');
  await expect(page.getByRole('table', { name: 'Forwarding rules' })).toContainText('Enabled');
  await expect(page.getByRole('button', { name: 'Simulate email', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Actions for/ })).toHaveCount(0);
  await expect(page.getByRole('switch')).toHaveCount(0);
  await page.goto(`/inbound/${sendingIds.received}`);
  await expect(page.getByRole('button', { name: 'Download original MIME' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reply', exact: true })).toHaveCount(0);
});

for (const width of [390, 1024])
  test(`the sending pages fit a screen of ${width} pixels`, async ({ page, request }) => {
    await start(page, request);
    await page.setViewportSize({ width, height: 900 });
    for (const path of [
      '/emails',
      '/suppressions',
      '/suppressions?address=gone%40acme.test',
      '/test-inbox',
      `/domains/${platformIds.domain}`,
      '/inbound',
      `/inbound/${sendingIds.received}`,
    ]) {
      await page.goto(path);
      await expect(page.locator('[data-slot="page-header"]')).toBeVisible();
      await expect(page.getByRole('main').locator('[aria-busy="true"]')).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    }
  });

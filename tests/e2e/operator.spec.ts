import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { fixtureUrl } from './origins';
async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}
async function verify(page: Page) {
  await page.getByLabel('Operator authenticator or recovery code').fill('654321');
  await page.getByRole('button', { name: 'Verify operator access' }).click();
  await expect(page.getByRole('navigation', { name: 'Platform console' })).toBeVisible();
}
async function openTab(
  page: Page,
  name: 'Summary' | 'Sending policy' | 'API keys' | 'Staff actions',
) {
  await page
    .getByRole('tablist', { name: 'Organization details' })
    .getByRole('tab', { name, exact: true })
    .click();
}
async function choose(page: Page, field: string, option: string | RegExp) {
  await page.getByRole('combobox', { name: field, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}
async function openPolicy(page: Page) {
  await page.getByRole('link', { name: 'Browser test workspace', exact: true }).click();
  await openTab(page, 'Sending policy');
}
test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});
test('tenant owner cannot open platform policy controls', async ({ page }) => {
  await login(page);
  await page.goto('/operator');
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'Platform operator access is required',
  );
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Platform console' })).toHaveCount(0);
});
test('operator stepup gates policy edits, rejects stale changes and records restoration', async ({
  page,
  request,
}, testInfo) => {
  const fixture = await request.post(`${fixtureUrl}/fixtures/operator`, {
    data: { allowed: true },
  });
  expect(fixture.ok()).toBe(true);
  await login(page);
  await page.goto('/operator');
  await expect(page.getByRole('heading', { name: 'Verify operator access' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Platform console' })).toHaveCount(0);
  await page.getByLabel('Operator authenticator or recovery code').fill('wrong');
  await page.getByRole('button', { name: 'Verify operator access' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('fresh authenticator');
  await verify(page);
  await openPolicy(page);
  await choose(page, 'Sending state', 'Approved');
  await page
    .getByLabel('Policy change reason')
    .fill('Reviewed domain ownership and pilot recipients.');
  await page.getByRole('button', { name: 'Save sending policy' }).click();
  await expect(page.getByText('Revision 1', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('operator-policy.png'), fullPage: true });
  await openTab(page, 'Staff actions');
  const audit = page.getByRole('region', { name: 'Staff actions' });
  await expect(audit).toContainText('Changed the sending policy');
  await expect(audit).toContainText('Reviewed domain ownership and pilot recipients.');
  await expect(audit).toContainText('Sending: Not approved → Approved');
  await expect(audit).toContainText('tester@example.test');
  await openTab(page, 'Sending policy');
  await request.post(`${fixtureUrl}/fixtures/operator`, {
    data: { allowed: true, stale: true },
  });
  await page.getByLabel('Daily recipient limit').fill('200');
  await page
    .getByLabel('Policy change reason')
    .fill('Reviewed proposed increase to pilot capacity.');
  await page.getByRole('button', { name: 'Save sending policy' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('revision changed');
  await page.reload();
  await openTab(page, 'Sending policy');
  await expect(page.getByLabel('Daily recipient limit')).toHaveValue('100');
  await page.getByLabel('Suppressed email').fill('reader@example.test');
  await page
    .getByLabel('Restoration reason')
    .fill('Reviewed corrected mailbox and documented recipient request.');
  await page.getByRole('button', { name: 'Restore suppression' }).click();
  await openTab(page, 'Staff actions');
  await expect(audit).toContainText('Restored a suppressed address');
  await expect(audit).toContainText('reader@example.test');
  await request.post(`${fixtureUrl}/fixtures/operator`, {
    data: { allowed: true, expired: true },
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Verify operator access' })).toBeVisible();
  await expect(page.getByLabel('Daily recipient limit')).toHaveCount(0);
});
test('viewer can inspect sending restrictions and held email without operator controls', async ({
  page,
  request,
}) => {
  const response = await request.post(`${fixtureUrl}/fixtures/sending-policy`, {
    data: { viewer: true },
  });
  const { id } = await response.json();
  await login(page);
  await page.goto('/emails');
  await expect(page.getByRole('region', { name: 'Organization sending access' })).toContainText(
    'Recipient feedback requires review',
  );
  await expect(page.getByRole('button', { name: 'Send email', exact: true })).toHaveCount(0);
  await expect(page.getByText(/can read/)).toBeVisible();
  await expect(page.getByLabel('Authenticated sending feedback')).toContainText(
    '24-hour recipient cohort: 20',
  );
  await expect(page.getByLabel('Authenticated sending feedback')).toContainText('Hard bounces: 1');
  await expect(page.getByLabel('Authenticated sending feedback')).toContainText('Complaints: 1');
  await expect(page.getByLabel('Authenticated sending feedback')).toContainText(
    'Unknown bounces: 2',
  );
  await expect(page.getByLabel('Sending state')).toHaveCount(0);
  await page.getByRole('link', { name: 'Held policy fixture' }).click();
  await expect(page).toHaveURL(new RegExp(`/emails/${id}$`));
  await expect(page.getByRole('region', { name: 'Email on hold' })).toContainText(
    'Flare checks again',
  );
  await expect(page.getByText('Transactional', { exact: true })).toBeVisible();
  await expect(page.getByText(/Revision 2/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel email', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save sending policy', exact: true })).toHaveCount(
    0,
  );
});
test('operator publishes and disables route revisions with explicit evidence', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/operator`, { data: { allowed: true } });
  await login(page);
  await page.goto('/operator/routes');
  await verify(page);
  const registry = page.getByRole('region', { name: 'Provider route registry' });
  await page.getByRole('button', { name: 'New route', exact: true }).click();
  await page.getByLabel('Provider route name', { exact: true }).fill('Pilot transactional route');
  await page.getByLabel('Named transport instance IDs').fill('fixture-postal');
  await page.getByLabel('Physical sending evidence reviewed').check();
  await page
    .getByLabel('Route change reason')
    .fill('Reviewed isolated provider configuration fixture.');
  await page.getByRole('button', { name: 'Publish route revision' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('physical IP evidence');
  await page.getByLabel('Physical sending IPs').fill('8.8.8.8');
  await page
    .getByLabel('Route proof reference')
    .fill('Synthetic browser proof, not real provider evidence.');
  await page.getByRole('button', { name: 'Publish route revision' }).click();
  const row = registry.getByRole('row').filter({ hasText: 'Pilot transactional route' });
  await expect(row).toContainText('Revision 1');
  await expect(row.getByText('Verified', { exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'Disable Pilot transactional route revision 1' }).click();
  await expect(page.getByRole('dialog')).toContainText('No organization uses this revision');
  await page
    .getByLabel('Route disable reason')
    .fill('Pause this route during a provider configuration review.');
  await page.getByRole('button', { name: 'Disable route revision', exact: true }).click();
  await expect(row.getByText('Disabled', { exact: true })).toBeVisible();
  await expect(
    row.getByRole('button', { name: 'Disable Pilot transactional route revision 1' }),
  ).toBeDisabled();
});
test('owner can cancel an unsent held email without changing sending approval', async ({
  page,
  request,
}) => {
  const fixture = await request.post(`${fixtureUrl}/fixtures/sending-policy`, {
    data: { viewer: false },
  });
  const { id } = await fixture.json();
  await login(page);
  await page.goto(`/emails/${id}`);
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Cancel email', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Cancel held email?');
  await dialog.getByRole('button', { name: 'Cancel email', exact: true }).click();
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Canceled');
  await expect(page.getByRole('region', { name: 'Organization sending access' })).toContainText(
    'Sending is paused',
  );
});

test('operator polling removes cached controls after session revocation', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/operator`, { data: { allowed: true } });
  await login(page);
  await page.goto('/operator');
  await verify(page);
  await expect(
    page.getByRole('link', { name: 'Browser test workspace', exact: true }),
  ).toBeVisible();
  await request.post(`${fixtureUrl}/fixtures/operator`, {
    data: { allowed: true, revoked: true },
  });
  await expect(page).toHaveURL(/\/login$/, { timeout: 25000 });
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Platform console' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Provider route registry' })).toHaveCount(0);
});

test('operator records and revokes domain evidence without bypassing readiness blockers', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/operator`, {
    data: { allowed: true },
  });
  await login(page);
  await page.goto('/operator');
  await verify(page);
  await openPolicy(page);
  const panel = page.getByRole('region', { name: 'Domain transport evidence' });
  await choose(page, 'Evidence domain', /^example\.test/);
  await expect(panel).toContainText('transport evidence missing');
  await expect(panel).toContainText('operator attestations');
  await choose(page, 'Evidence transport instance', /^fixture-postal/);
  await panel
    .getByLabel('Received evidence reference')
    .fill('Synthetic contract evidence, not production verification.');
  const observation = new Date(Date.now() - 60000);
  const local = new Date(observation.getTime() - observation.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
  await panel.getByLabel('Evidence observation time').fill(local);
  await panel.getByLabel('Observed DKIM signing domain').fill('example.test');
  await panel.getByLabel('Observed envelope MAIL FROM domain').fill('psrp.example.test');
  for (const method of ['DKIM', 'SPF', 'DMARC'])
    await panel.getByLabel(`Trusted receiver reports ${method} pass`, { exact: true }).check();
  await panel
    .getByLabel('Evidence review reason')
    .fill('Reviewed synthetic trusted receiver authentication results.');
  await panel.getByRole('button', { name: 'Record domain evidence' }).click();
  await expect(panel).toContainText('dns evidence stale');
  await expect(panel.getByText('Blocked', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Sending state')).toContainText('Not approved');
  await panel.getByRole('button', { name: 'Revoke evidence for fixture-postal' }).click();
  await page
    .getByLabel('Evidence revocation reason')
    .fill('Provider configuration changed and requires new verification.');
  await page.getByRole('button', { name: 'Revoke domain evidence', exact: true }).click();
  await expect(panel).toContainText('transport evidence revoked');
  await expect(panel.getByText('Revoked', { exact: true })).toBeVisible();
});

test('viewer distinguishes verified domain ownership from blocked Production readiness', async ({
  page,
  request,
}) => {
  const response = await request.post(`${fixtureUrl}/fixtures/domain-readiness`, {
    data: {},
  });
  const { id } = await response.json();
  await login(page);
  await page.goto(`/domains/${id}`);
  const panel = page.getByRole('region', { name: 'Domain sending readiness' });
  const ownership = panel.getByRole('listitem').filter({ hasText: 'Domain ownership' });
  await expect(ownership).toContainText('Verified');
  await expect(panel).toContainText('approved route unavailable');
  await expect(panel).toContainText('DNS evidence stale or future dated');
  await expect(panel).toContainText(
    'Production requires DNS and transport evidence less than 24 hours old',
  );
  await expect(page.getByRole('button', { name: 'Verify DNS records' })).toHaveCount(0);
  await request.post(`${fixtureUrl}/fixtures/domain-readiness`, {
    data: { id, route: true },
  });
  await page.reload();
  await expect(panel).toContainText('fixture-postal');
  await expect(panel).toContainText('transport evidence missing');
  await expect(panel).toContainText('Not aligned');
  await expect(panel).toContainText('Unknown');
  await expect(panel.getByText('Readiness passes', { exact: true })).toHaveCount(0);
});

test('operator can suspend an organization while preserving its disabled route binding', async ({
  page,
  request,
}) => {
  const fixture = await request.post(`${fixtureUrl}/fixtures/operator`, {
    data: { allowed: true, disabled_binding: true },
  });
  const { org_id } = await fixture.json();
  await login(page);
  await page.goto('/operator');
  await verify(page);
  await openPolicy(page);
  const route = page.getByLabel('Transactional route', { exact: true });
  await expect(route).toContainText('Previously approved route · revision 1 · not active');
  const policy = await page.request.get(`/api/operator/sending-policies/${org_id}`);
  const boundId = (await policy.json()).route_bindings.transactional.id;
  await choose(page, 'Sending state', 'Suspended');
  await page
    .getByLabel('Policy change reason')
    .fill('Suspend this organization during provider review.');
  const saved = page.waitForRequest(
    (req) =>
      req.method() === 'PATCH' && req.url().endsWith(`/api/operator/sending-policies/${org_id}`),
  );
  await page.getByRole('button', { name: 'Save sending policy' }).click();
  const savedRequest = await saved;
  const payload = savedRequest.postDataJSON();
  const savedResponse = await savedRequest.response();
  expect(savedResponse?.status(), 'Suspension preserves an unchanged disabled binding').toBe(200);
  expect(await savedResponse!.json()).toMatchObject({
    state: 'suspended',
    revision: 1,
    route_bindings: { transactional: { id: boundId, revision: 1 } },
  });
  await expect(page.getByLabel('Sending state')).toContainText('Suspended');
  await expect(route).toContainText('Previously approved route · revision 1 · not active');
  expect(payload).toEqual({
    expected_revision: 0,
    reason: 'Suspend this organization during provider review.',
    state: 'suspended',
  });
  await choose(page, 'Trust tier', 'Pareto');
  await page
    .getByLabel('Policy change reason')
    .fill('Attempt to move the disabled route to another trust tier.');
  await page.getByRole('button', { name: 'Save sending policy' }).click();
  await expect(page.getByRole('region', { name: 'Why' }).getByRole('alert')).toContainText(
    'active verified revision',
  );
});

test('operator finds, sorts and opens organizations', async ({ page, request }) => {
  await request.post(`${fixtureUrl}/fixtures/operator`, { data: { allowed: true } });
  await login(page);
  await page.goto('/operator');
  await verify(page);
  const row = page.getByRole('row').filter({ hasText: 'Browser test workspace' });
  await expect(row).toContainText('Not approved');
  await expect(row).toContainText('1,200');
  await expect(row).toContainText('0.25%');
  await page.getByPlaceholder('Search organizations…').fill('no such client');
  await expect(row).toHaveCount(0);
  await page.getByPlaceholder('Search organizations…').fill('browser');
  await expect(page).toHaveURL(/q=browser/);
  await row.getByRole('link').click();
  await expect(page.getByRole('region', { name: 'Members' })).toContainText('tester@example.test');
  await expect(page.getByRole('region', { name: 'Environments' })).toContainText(
    'Capture (nothing leaves)',
  );
  await expect(page.getByRole('region', { name: 'Domains' })).toContainText('example.test');
  await page.getByRole('main').getByRole('link', { name: 'Organizations' }).click();
  await expect(page.getByPlaceholder('Search organizations…')).toHaveValue('browser');
});

async function openConsole(page: Page, request: APIRequestContext, data: object, path = '') {
  await request.post(`${fixtureUrl}/fixtures/operator`, { data: { allowed: true, ...data } });
  await login(page);
  await page.goto(`/operator${path}`);
  await verify(page);
}
const firstRow = (page: Page) =>
  page.getByRole('table', { name: 'Organizations' }).getByRole('row').nth(1);

test('operator sorts every organization on the server, across pages', async ({ page, request }) => {
  const clients = Array.from({ length: 30 }, (_, index) => `A client ${index + 10}`);
  await openConsole(page, request, { clients });
  await expect(firstRow(page)).toContainText('A client 10');
  await expect(page.getByRole('link', { name: 'Browser test workspace' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.getByText('26–31 of 31', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Bounces', exact: true }).click();
  await expect(firstRow(page)).toContainText('Browser test workspace');
  await expect(page.getByText('1–25 of 31', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\?sort=bounce_rate$/);
  await page.reload();
  await expect(firstRow(page)).toContainText('Browser test workspace');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.getByText('26–31 of 31', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Previous page', exact: true }).click();
  await expect(firstRow(page)).toContainText('Browser test workspace');
  await page.goto('/operator?page=2&after=00000000-0000-4000-8000-0000000000ff');
  await expect(page.getByText('This page has moved')).toBeVisible();
  await page.getByRole('button', { name: 'Back to the first page' }).click();
  await expect(firstRow(page)).toContainText('A client 10');
});

test('operator still sees the organizations when counting takes too long', async ({
  page,
  request,
}) => {
  await openConsole(page, request, {
    clients: ['Harbour Books'],
    behavior: { slow_counts: true },
  });
  const notice = page.getByRole('main').getByRole('status');
  await expect(notice.filter({ hasText: 'Some counts are unknown' })).toBeVisible();
  await expect(firstRow(page)).toContainText('Unknown');
  await page.getByRole('button', { name: 'Bounces', exact: true }).click();
  await expect(notice.filter({ hasText: 'Not sorted by bounces' })).toBeVisible();
  await expect(firstRow(page)).toContainText('Browser test workspace');
  await expect(page.getByRole('link', { name: 'Harbour Books', exact: true })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Organization' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  await request.post(`${fixtureUrl}/fixtures/operator`, {
    data: { allowed: true, behavior: { slow_counts: false } },
  });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(notice.filter({ hasText: 'Not sorted by bounces' })).toHaveCount(0);
  await expect(page.getByRole('columnheader', { name: 'Bounces' })).toHaveAttribute(
    'aria-sort',
    'descending',
  );
});

test('operator reads the API keys of a client and changes the mail of one', async ({
  page,
  request,
}) => {
  await openConsole(page, request, {});
  await page.getByRole('link', { name: 'Browser test workspace', exact: true }).click();
  await openTab(page, 'API keys');
  const keys = page.getByRole('table', { name: 'API keys' });
  const row = (name: string) => keys.getByRole('row').filter({ hasText: name });
  await expect(row('Checkout service')).toContainText('fl_checkout…');
  await expect(row('Checkout service')).toContainText('Production');
  await expect(row('Checkout service')).toContainText('Active');
  await expect(row('Checkout service')).toContainText('Feb 3');
  await expect(row('Old import')).toContainText('Revoked');
  await expect(row('Old import')).toContainText('Never');
  await expect(row('Old import').getByRole('button')).toHaveCount(0);
  await expect(row('Short trial')).toContainText('Expired');
  await page.getByRole('button', { name: 'Next page of API keys' }).click();
  await expect(row('Worker 27')).toBeVisible();
  await page.getByRole('button', { name: 'First page of API keys' }).click();
  await row('Checkout service').getByRole('button').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('checkbox', { name: 'Allow critical sending' })).toBeDisabled();
  await choose(page, 'Kind of mail', 'Transactional');
  await dialog.getByRole('button', { name: 'Save key' }).click();
  await expect(dialog).toContainText('Write at least 10 characters.');
  await dialog.getByLabel('Reason').fill('Receipts only, agreed with the client.');
  await request.post(`${fixtureUrl}/fixtures/operator`, { data: { allowed: true, stale: true } });
  await dialog.getByRole('button', { name: 'Save key' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Nothing was saved');
  await dialog.getByRole('button', { name: 'Save key' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row('Checkout service')).toContainText('Set for this key');
  await page.reload();
  await expect(row('Checkout service')).toContainText('Set for this key');
  await openTab(page, 'Staff actions');
  await expect(page.getByRole('region', { name: 'Staff actions' })).toContainText(
    'Kind of mail: none → transactional',
  );
});

test('operator sees who loses their sending before a route is disabled', async ({
  page,
  request,
}) => {
  const publish = await request.post(`${fixtureUrl}/fixtures/operator`, {
    data: {
      allowed: true,
      active_route: 'Pilot route',
      behavior: { slow_usage: true },
    },
  });
  expect(publish.ok()).toBe(true);
  await login(page);
  await page.goto('/operator/routes');
  await verify(page);
  await page.getByRole('button', { name: 'Disable Pilot route revision 1' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('alert')).toContainText('We could not find out who uses');
  await request.post(`${fixtureUrl}/fixtures/operator`, {
    data: {
      allowed: true,
      behavior: {
        slow_usage: false,
        route_users: [
          { name: 'Browser test workspace', purposes: ['transactional'], waiting_emails: 12 },
          { name: 'Harbour Books', state: 'suspended', purposes: [], waiting_emails: 1 },
        ],
      },
    },
  });
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog).toContainText(
    'This affects 2 organizations and holds 13 emails that have not left yet.',
  );
  const users = dialog.getByRole('region', { name: 'Organizations that use this route' });
  await expect(users.getByRole('listitem').first()).toContainText(
    'Transactional mail · 12 emails waiting',
  );
  await expect(users.getByRole('listitem').last()).toContainText('Suspended');
  await dialog.getByLabel('Route disable reason').fill('The provider asked us to stop this pool.');
  await dialog.getByRole('button', { name: 'Disable route revision' }).click();
  await expect(dialog).toContainText('Give these organizations another route');
  await dialog.getByRole('link', { name: 'Browser test workspace' }).click();
  await expect(page.getByRole('tab', { name: 'Sending policy' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('form', { name: 'Sending policy' })).toBeVisible();
});

test('operator onboards a client and sends the owner a new invitation', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/operator`, { data: { allowed: true } });
  await login(page);
  await page.goto('/operator');
  await verify(page);
  const dialog = page.getByRole('dialog');
  const create = async () => {
    await page.getByRole('button', { name: 'New organization' }).click();
    await dialog.getByLabel('Organization name').fill('Harbour Books');
    await dialog.getByLabel('First owner’s email').fill('owner@harbour.test');
    await dialog.getByRole('button', { name: 'Create and invite' }).click();
  };
  await create();
  await expect(dialog).toContainText('Harbour Books is ready');
  await expect(dialog).toContainText('We emailed the invitation to owner@harbour.test');
  await expect(dialog.locator('code')).toContainText('/invite?token=');
  await page.keyboard.press('Escape');
  await create();
  await expect(dialog.getByRole('alert')).toContainText('already exists');
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Harbour Books', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Open invitations' })).toContainText(
    'owner@harbour.test',
  );
  const owner = page.getByRole('region', { name: 'First owner' });
  await owner.getByLabel('Owner’s email').fill('director@harbour.test');
  await owner.getByRole('button', { name: 'Send a new invitation' }).click();
  await expect(owner).toContainText('We emailed the invitation to director@harbour.test');
});

test('operator suspends with a reason and resumes sending', async ({ page, request }) => {
  await request.post(`${fixtureUrl}/fixtures/operator`, {
    data: { allowed: true, disabled_binding: true },
  });
  await login(page);
  await page.goto('/operator');
  await verify(page);
  await page.getByRole('link', { name: 'Browser test workspace', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Suspend sending' }).click();
  await dialog.getByRole('button', { name: 'Suspend sending' }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Reason').fill('Purchased list reported by a provider.');
  await dialog.getByRole('button', { name: 'Suspend sending' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Sending is suspended.')).toBeVisible();
  await expect(page.getByText('Purchased list reported by a provider.')).toBeVisible();
  await page.getByRole('button', { name: 'Resume sending' }).click();
  await dialog.getByLabel('Reason').fill('The client removed the purchased list.');
  await dialog.getByRole('button', { name: 'Resume sending' }).click();
  await expect(page.getByRole('button', { name: 'Suspend sending' })).toBeVisible();
  await openTab(page, 'Staff actions');
  const audit = page.getByRole('region', { name: 'Staff actions' });
  await expect(audit).toContainText('Sending: Approved → Suspended');
  await expect(audit).toContainText('Sending: Suspended → Approved');
});

test('operator can still suspend after the policy changed elsewhere, and is told what changed', async ({
  page,
  request,
}) => {
  const elsewhere = (policy: object) =>
    request.post(`${fixtureUrl}/fixtures/operator`, { data: { allowed: true, policy } });
  await elsewhere({ state: 'approved' });
  await login(page);
  await page.goto('/operator');
  await verify(page);
  await page.getByRole('link', { name: 'Browser test workspace', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Suspend sending' })).toBeVisible();
  await elsewhere({ daily_limit: 250 });
  await page.getByRole('button', { name: 'Suspend sending' }).click();
  const dialog = page.getByRole('dialog');
  const submit = dialog.getByRole('button', { name: 'Suspend sending' });
  await expect(dialog.getByRole('status')).toContainText('Daily limit: 100 → 250');
  await dialog.getByLabel('Reason').fill('Purchased list reported by a provider.');
  await elsewhere({ per_minute_limit: 5 });
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText('Nothing was saved');
  await expect(dialog.getByRole('status')).toContainText('Per-minute limit: 10 → 5');
  await expect(dialog.getByLabel('Reason')).toHaveValue('Purchased list reported by a provider.');
  await submit.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Sending is suspended.')).toBeVisible();
  await openTab(page, 'Sending policy');
  await elsewhere({ daily_limit: 300 });
  await page.getByLabel('Recipients per minute').fill('7');
  await page.getByLabel('Policy change reason').fill('Lower the rate during the review.');
  await page.getByRole('button', { name: 'Save sending policy' }).click();
  await expect(page.getByText('Daily limit: 250 → 300')).toBeVisible();
  await expect(page.getByLabel('Daily recipient limit')).toHaveValue('300');
  await page.getByLabel('Recipients per minute').fill('7');
  await page.getByLabel('Policy change reason').fill('Lower the rate during the review.');
  await page.getByRole('button', { name: 'Save sending policy' }).click();
  await expect(page.getByText('Daily limit: 250 → 300')).toHaveCount(0);
  await expect(page.getByLabel('Recipients per minute')).toHaveValue('7');
});

test('operator pages through many organizations', async ({ page, request }) => {
  const clients = Array.from({ length: 30 }, (_, index) => `Client ${index + 1}`);
  await request.post(`${fixtureUrl}/fixtures/operator`, {
    data: { allowed: true, clients },
  });
  await login(page);
  await page.goto('/operator');
  await verify(page);
  await expect(page.getByText('1–25 of 31', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.getByText('26–31 of 31', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Client 9', exact: true })).toBeVisible();
  await page.getByPlaceholder('Search organizations…').fill('client 12');
  await expect(page.getByText('1–1 of 1', { exact: true })).toBeVisible();
});

test('operator reads platform health', async ({ page, request }) => {
  await request.post(`${fixtureUrl}/fixtures/operator`, { data: { allowed: true } });
  await login(page);
  await page.goto('/operator/health');
  await verify(page);
  await expect(page.getByText('Rust engine')).toBeVisible();
  await expect(page.getByText('2 things need attention')).toBeVisible();
  await expect(page.getByText('Transport fixture-postal: failing.')).toBeVisible();
  await expect(page.getByText('oldest', { exact: false })).toBeVisible();
  const transports = page.getByRole('region', { name: 'Transports' });
  await expect(transports).toContainText('Failing');
  await expect(transports).toContainText('Provider refused the connection');
  await expect(page.getByRole('region', { name: 'Open alerts' })).toContainText('No open alerts.');
});

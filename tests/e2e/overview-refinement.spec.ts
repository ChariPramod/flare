import { expect, test, type Page } from '@playwright/test';
import { startInDeveloperView } from './workspace-view';
import { fixtureUrl } from './origins';

const approvedPolicy = {
  state: 'approved',
  daily_limit: 100,
  per_minute_limit: 10,
  usage: { reserved: 0, sent_24h: 0 },
  feedback: { recipients_24h: 0, hard_bounces: 0, complaints: 0, unknown: 0 },
};
const readyDomain = {
  id: '0a42381e-60e6-4a08-b425-2a6d80042caa',
  name: 'ready.example.test',
  status: 'verified',
  sending: true,
  checked_at: new Date().toISOString(),
  readiness: { blockers: [], transports: [{ ready: true, blockers: [] }] },
};

async function login(page: Page) {
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}

function email(index: number, status: string) {
  return {
    id: `c9724c82-164a-4552-a28a-${String(index).padStart(12, '0')}`,
    subject: `Message ${index}`,
    status,
    created_at: new Date(Date.UTC(2026, 9, 1, 10, index)).toISOString(),
    hold_reason: status === 'held' ? 'quota_exhausted' : null,
    next_attempt_at: null,
  };
}

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

test('overview separates recent outcomes, filters attention and keeps the fetched-list scope visible', async ({
  page,
}) => {
  const messages = [
    ...Array.from({ length: 6 }, (_, index) => email(index + 1, 'held')),
    email(7, 'failed'),
    email(8, 'failed'),
    email(9, 'queued'),
    email(10, 'sent'),
    email(11, 'delivered'),
  ];
  await page.route('**/api/emails', (route) => route.fulfill({ json: messages }));
  await page.route('**/api/sending-policy', (route) => route.fulfill({ json: approvedPolicy }));
  await page.route('**/api/domains', (route) => route.fulfill({ json: [readyDomain] }));
  await login(page);

  const recent = page.getByRole('region', { name: 'Recent emails', exact: true });
  await expect(recent.getByRole('listitem')).toHaveCount(5);
  await expect(recent.getByRole('listitem').first()).toContainText('Message 11');
  await expect(recent.getByRole('listitem').nth(1)).toContainText('Sent');
  await expect(recent.getByRole('listitem').nth(2)).toContainText('Queued');
  await expect(recent).toContainText('Sent means the next mail server took it.');
  const attention = page.getByRole('region', { name: 'Needs attention', exact: true });
  await expect(attention).toContainText('Emails of the latest 100 that did not arrive');
  await expect(attention).toContainText('Showing 5 of 8 in this list');
  await attention.getByRole('button', { name: 'On hold 6', exact: true }).click();
  await expect(attention).toContainText('Showing 5 of 6 in this list');
  await expect(attention.getByRole('link', { name: /Message 8/ })).toHaveCount(0);
  await expect(attention.getByRole('button', { name: 'On hold 6', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await attention.getByRole('button', { name: 'Failed 2', exact: true }).click();
  await expect(attention.getByRole('listitem')).toHaveCount(2);
  await expect(attention.getByRole('link', { name: 'See them all' })).toHaveAttribute(
    'href',
    '/emails?status=failed',
  );
  await recent.getByRole('link', { name: 'Message 10', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/emails/${messages[9]!.id}$`));
});

test('refresh disables repeated requests and removes stale success after a failed refresh', async ({
  page,
}) => {
  let fail = false;
  let release: (() => void) | undefined;
  let requests = 0;
  await page.route('**/api/sending-policy', async (route) => {
    requests++;
    if (!fail) return route.fulfill({ json: approvedPolicy });
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return route.fulfill({ status: 503, json: { message: 'Policy check unavailable' } });
  });
  await login(page);
  const access = page.getByRole('region', { name: 'Sending access', exact: true });
  const freshness = page.getByRole('status', { name: 'Overview refresh status' });
  await expect(access).toContainText('Approved');
  await expect(freshness).toContainText('Updated');
  fail = true;
  await page.getByRole('button', { name: 'Refresh overview' }).click();
  await expect(page.getByRole('button', { name: 'Refresh overview' })).toBeDisabled();
  await expect(freshness).toContainText('Updating overview');
  await expect.poll(() => Boolean(release)).toBe(true);
  release!();
  await expect(access).toContainText('Sending policy unavailable');
  await expect(access).not.toContainText('Approved');
  await expect(freshness).toContainText('Some data is unavailable');
  await expect(freshness).not.toContainText('Updated');
  await expect(
    page.getByRole('heading', { name: 'Some checks could not be loaded.', exact: true }),
  ).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Refresh overview' }).click();
  await expect(access).toContainText('Approved');
  await expect(freshness).toContainText('Updated');
  expect(requests).toBe(3);
});

test('empty workspace gives an honest next step and viewer language stays read-only', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/sending-policy`, {
    data: { viewer: true, state: 'approved' },
  });
  await page.route('**/api/emails', (route) => route.fulfill({ json: [] }));
  await login(page);
  await expect(
    page.getByRole('heading', { name: 'Flare needs a domain to send from.', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('Ask an admin of your team to add one.', { exact: false }),
  ).toBeVisible();
  const recent = page.getByRole('region', { name: 'Recent emails', exact: true });
  await expect(recent).toContainText('No emails yet');
  await expect(recent).toContainText('Emails will show up here with their status.');
  await expect(page.getByRole('link', { name: 'Set up a domain', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Build a workflow', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Needs attention', exact: true })).toContainText(
    'Your first message starts here',
  );
});

test('the first request is at the top until the first email was sent', async ({ page }) => {
  let sent = false;
  await page.route('**/api/emails', (route) =>
    route.fulfill({ json: sent ? [email(1, 'delivered')] : [] }),
  );
  await page.route('**/api/sending-policy', (route) => route.fulfill({ json: approvedPolicy }));
  await page.route('**/api/domains', (route) => route.fulfill({ json: [readyDomain] }));
  await login(page);
  const steps = page.getByRole('region', { name: 'First steps', exact: true });
  await expect(steps).toContainText('Send your first email');
  const code = page.getByRole('heading', { name: 'Send from your code', exact: true });
  await expect(code).toBeVisible();
  const access = page.getByRole('region', { name: 'Sending access', exact: true });
  const top = async (part: typeof code) => (await part.boundingBox())!.y;
  expect(await top(code)).toBeLessThan(await top(access));
  sent = true;
  await expect(steps).toHaveCount(0);
  await expect(code).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Send from your code' }).click();
  await expect(page.getByRole('dialog', { name: 'Send from your code' })).toBeVisible();
});

test('Production offers workflows to look at and does not claim that ready domains prove delivery', async ({
  page,
}) => {
  await page.route('**/api/sending-policy', (route) => route.fulfill({ json: approvedPolicy }));
  await page.route('**/api/domains', (route) => route.fulfill({ json: [readyDomain] }));
  await login(page);
  await page.getByLabel('Environment', { exact: true }).selectOption({ label: 'Production' });
  await expect(page.getByText('Explore your journeys', { exact: true })).toBeVisible();
  await expect(page.getByText('Design and test a journey', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Sender readiness', exact: true })).toContainText(
    '1 of 1 sending domains ready',
  );
  await expect(
    page.getByText('Delivered means the recipient’s server confirmed it.', { exact: false }),
  ).toBeVisible();
});

test('policy suspension takes priority over ready domains and zero usage', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/sending-policy`);
  await page.route('**/api/domains', (route) => route.fulfill({ json: [readyDomain] }));
  await login(page);
  await expect(
    page.getByRole('heading', {
      name: 'Sending is paused for your organization.',
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'See emails on hold', exact: true })).toHaveAttribute(
    'href',
    '/emails?status=held',
  );
  await expect(page.getByRole('link', { name: 'Build a workflow', exact: true })).toHaveCount(0);
});

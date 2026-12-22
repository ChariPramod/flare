import { test, expect, type Page } from '@playwright/test';
import { startInDeveloperView } from './workspace-view';
import { fixtureUrl } from './origins';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });
const inboxOf = (page: Page) => page.getByRole('region', { name: 'In-app inbox', exact: true });
const control = (page: Page, body: Record<string, unknown>) =>
  page.request.post(`${fixtureUrl}/fixtures/inbox`, { data: body });
async function openInbox(page: Page, body: Record<string, unknown>) {
  await page.request.post(`${fixtureUrl}/reset`);
  await control(page, body);
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await page.goto('/subscribers/browser-inbox-reader');
  return inboxOf(page);
}

test('loads, counts, reads, archives and brings back a message', async ({ page }) => {
  const inbox = await openInbox(page, {
    messages: [
      { subject: 'Second message' },
      { subject: 'First message' },
      { subject: 'Old message', read: true, archived: true },
    ],
  });
  await expect(inbox.getByRole('list', { name: 'Messages' }).getByRole('listitem')).toHaveCount(2);
  await expect(inbox.getByText('2 unread', { exact: true })).toBeVisible();
  await inbox.getByRole('button', { name: 'Mark “First message” as read' }).click();
  await expect(inbox.getByText('1 unread', { exact: true })).toBeVisible();
  await inbox.getByRole('button', { name: 'Mark “First message” as unread' }).click();
  await expect(inbox.getByText('2 unread', { exact: true })).toBeVisible();
  await inbox.getByRole('button', { name: 'Archive “First message”' }).click();
  await expect(inbox.getByText('First message', { exact: true })).toHaveCount(0);
  await inbox.getByRole('radio', { name: 'Archived', exact: true }).click();
  await expect(inbox.getByText('Old message', { exact: true })).toBeVisible();
  await inbox.getByRole('button', { name: 'Move “First message” back' }).click();
  await expect(inbox.getByText('First message', { exact: true })).toHaveCount(0);
  await inbox.getByRole('radio', { name: 'All', exact: true }).click();
  await expect(inbox.getByRole('list', { name: 'Messages' }).getByRole('listitem')).toHaveCount(3);
  await inbox.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(inbox.getByText('0 unread', { exact: true })).toBeVisible();
  await inbox.getByRole('radio', { name: 'Unread', exact: true }).click();
  await expect(inbox.getByText('Everything is read')).toBeVisible();
});

test('shows a new message live and keeps the chosen action', async ({ page }) => {
  const inbox = await openInbox(page, {});
  await expect(inbox.getByText('Nothing here yet')).toBeVisible();
  await expect(inbox.getByText('Live', { exact: true })).toBeVisible();
  await control(page, {
    arrive: {
      subject: 'It just arrived',
      primary_action: { label: 'Track it', redirect: { url: '/track' }, completed_at: null },
      secondary_action: { label: 'Not now', redirect: null, completed_at: null },
    },
  });
  await expect(inbox.getByText('It just arrived', { exact: true })).toBeVisible({ timeout: 2000 });
  await expect(inbox.getByText('1 unread', { exact: true })).toBeVisible();
  await inbox.getByRole('button', { name: 'Track it', exact: true }).click();
  await expect(inbox.getByText('Track it, chosen')).toBeVisible();
  await expect(inbox.getByRole('button', { name: 'Track it', exact: true })).toHaveCount(0);
  await expect(inbox.getByText('0 unread', { exact: true })).toBeVisible();
});

test('keeps working without the live stream and says how often it checks', async ({ page }) => {
  const inbox = await openInbox(page, { streaming: false, messages: [{ subject: 'Earlier' }] });
  await expect(inbox.getByText('Earlier', { exact: true })).toBeVisible();
  await expect(inbox.getByText('Checks every 10 seconds')).toBeVisible();
  await control(page, { arrive: { subject: 'Found by checking' } });
  await expect(inbox.getByText('Found by checking', { exact: true })).toBeVisible({
    timeout: 15000,
  });
});

test('a failed load says why and Retry brings the messages', async ({ page }) => {
  const inbox = await openInbox(page, { failing: true, messages: [{ subject: 'Still there' }] });
  await expect(inbox.getByText('The inbox did not load')).toBeVisible();
  await expect(inbox.getByText('The inbox is not available right now.')).toBeVisible();
  await control(page, { failing: false });
  await inbox.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(inbox.getByText('Still there', { exact: true })).toBeVisible();
  await expect(inbox.getByText('The inbox did not load')).toHaveCount(0);
});

test('works with the keyboard alone and keeps the focus when a message leaves', async ({
  page,
}) => {
  const inbox = await openInbox(page, {
    messages: [{ subject: 'One' }, { subject: 'Two' }, { subject: 'Three' }],
  });
  const row = (name: string) => inbox.getByRole('button', { name: new RegExp(`^${name} `) });
  await row('One').focus();
  await page.keyboard.press('ArrowDown');
  await expect(row('Two')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(inbox.getByText('2 unread', { exact: true })).toBeVisible();
  await inbox.getByRole('button', { name: 'Archive “Two”' }).focus();
  await page.keyboard.press('Enter');
  await expect(row('Two')).toHaveCount(0);
  await expect(row('Three')).toBeFocused();
});

test('saves a preference and shows it again', async ({ page }) => {
  const inbox = await openInbox(page, {});
  await inbox.getByRole('button', { name: 'Preferences', exact: true }).click();
  const email = inbox.getByRole('switch', { name: /Every workflow.*email|email.*Every workflow/i });
  await expect(email).toBeChecked();
  await email.click();
  await expect(email).not.toBeChecked();
  await inbox.getByRole('button', { name: 'Back to messages' }).click();
  await inbox.getByRole('button', { name: 'Preferences', exact: true }).click();
  await expect(email).not.toBeChecked();
});

test('sends the token in a header, never in an address or in the copied code', async ({ page }) => {
  const addresses: string[] = [];
  const headers: (string | undefined)[] = [];
  page.on('request', (request) => {
    addresses.push(request.url());
    if (new URL(request.url()).pathname.startsWith('/inbox/') && request.method() !== 'OPTIONS')
      headers.push(request.headers().authorization);
  });
  const inbox = await openInbox(page, { messages: [{ subject: 'Private' }] });
  await inbox.getByRole('button', { name: /^Private / }).click();
  await expect(inbox.getByText('0 unread', { exact: true })).toBeVisible();
  await expect(inbox.getByText('Live', { exact: true })).toBeVisible();
  expect(headers.length).toBeGreaterThan(3);
  expect(headers.every((value) => value === 'Bearer fixture-token-1')).toBe(true);
  await inbox.getByRole('button', { name: 'Get the code' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('/inbox/');
  for (const tab of await dialog.getByRole('tab').all()) {
    await tab.click();
    await expect(dialog).toContainText('browser-inbox-reader');
    await expect(dialog).not.toContainText('fixture-token');
  }
  expect([...addresses, page.url()].filter((address) => address.includes('token-1'))).toEqual([]);
});

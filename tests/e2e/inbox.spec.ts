import { test, expect, type Page } from '@playwright/test';
import { openPage, startInDeveloperView } from './workspace-view';
import { fixtureUrl } from './origins';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });
test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

const id = 'browser-inbox-reader';
const title = 'Fixture notification';
const inboxOf = (page: Page) => page.getByRole('region', { name: 'In-app inbox', exact: true });
async function control(page: Page, body: Record<string, unknown> = {}) {
  const answer = await page.request.post(`${fixtureUrl}/fixtures/inbox`, { data: body });
  return (await answer.json()) as {
    issued: number;
    opened: number;
    closed: number;
    reads: number;
    writes: number;
    open: number;
    waiting: boolean;
  };
}
async function login(page: Page, viewer = false) {
  const failures: string[] = [];
  const session = { revoked: false };
  page.on('pageerror', (error) => failures.push(error.message));
  await page.route('**/api/session', async (route) => {
    if (session.revoked) return route.fulfill({ status: 401, json: { message: 'Unavailable' } });
    const response = await route.fetch();
    const body = await response.json();
    body.principal.role = viewer ? 'viewer' : 'owner';
    body.principal.sessionId = 'b26f1450-619c-44da-9b31-6328b271fd83';
    await route.fulfill({ response, json: body });
  });
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  return { failures, session };
}

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 390, height: 430 },
])
  test(`the inbox fits the ${viewport.width}×${viewport.height} viewport and accepts clicks`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { failures } = await login(page);
    await control(page, {
      messages: [
        ...Array.from({ length: 6 }, (_, index) => ({ subject: `Newer message ${index + 1}` })),
        { subject: title, body: `Unbroken${'x'.repeat(300)}` },
      ],
    });
    await page.goto(`/subscribers/${id}`);
    const inbox = inboxOf(page);
    await expect(inbox.getByText('7 unread', { exact: true })).toBeVisible();
    const row = inbox.getByRole('button', { name: new RegExp(`^${title}`) });
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport();
    for (const width of [viewport.width, viewport.width - 30]) {
      await page.setViewportSize({ width, height: viewport.height });
      const bounds = (await inbox.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);
    }
    await row.click();
    await expect(inbox.getByText('6 unread', { exact: true })).toBeVisible();
    expect((await control(page)).writes).toBe(1);
    expect(failures).toEqual([]);
  });

test('a viewer reads escaped messages and cannot change them', async ({ page }) => {
  await login(page, true);
  await control(page, {
    messages: [
      {
        subject: title,
        body: '<img src="https://untrusted.invalid/image">This stays text.',
        primary_action: { label: 'Track it', redirect: null, completed_at: null },
      },
    ],
  });
  await page.goto(`/subscribers/${id}`);
  const inbox = inboxOf(page);
  await expect(inbox.getByText(title, { exact: true })).toBeVisible();
  await expect(inbox.getByText('nothing you do here changes it', { exact: false })).toBeVisible();
  await expect(inbox.getByText('This stays text.', { exact: false })).toBeVisible();
  await expect(inbox.getByText('Live', { exact: true })).toBeVisible();
  await expect(inbox.locator('img')).toHaveCount(0);
  await expect(inbox.getByRole('button', { name: /mark|archive|track it/i })).toHaveCount(0);
  await inbox.getByRole('button', { name: 'Preferences', exact: true }).click();
  for (const choice of await inbox.getByRole('switch').all()) await expect(choice).toBeDisabled();
  await openPage(page, 'Notifications', 'Overview');
  await expect.poll(async () => (await control(page)).open).toBe(0);
  expect((await control(page)).writes).toBe(0);
});

test('ended access hides the messages, says so, and reconnecting asks for a new token', async ({
  page,
}) => {
  await login(page);
  await control(page, { messages: [{ subject: title }] });
  await page.goto(`/subscribers/${id}`);
  const inbox = inboxOf(page);
  await expect(inbox.getByText(title, { exact: true })).toBeVisible();
  await expect(inbox.getByText('Live', { exact: true })).toBeVisible();
  expect((await control(page)).issued).toBe(1);
  await control(page, { expire: true });
  await expect(inbox.getByText('Access to this inbox has ended')).toBeVisible({ timeout: 15000 });
  await expect(inbox.getByText(title, { exact: true })).toHaveCount(0);
  await expect(page.getByText('Fixture token detail')).toHaveCount(0);
  await inbox.getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect(inbox.getByText(title, { exact: true })).toBeVisible();
  await expect(inbox.getByText('Live', { exact: true })).toBeVisible();
  expect(await control(page)).toMatchObject({ issued: 2, open: 1, writes: 0 });
});

test('a revoked session removes the inbox and closes its stream', async ({ page }) => {
  const { session } = await login(page);
  await control(page, { messages: [{ subject: title }] });
  await page.goto(`/subscribers/${id}`);
  await expect(inboxOf(page).getByText(title, { exact: true })).toBeVisible();
  await expect.poll(async () => (await control(page)).open).toBe(1);
  session.revoked = true;
  await expect(page).toHaveURL(/\/login\?reason=session-expired$/, { timeout: 20000 });
  await expect.poll(async () => (await control(page)).open).toBe(0);
  await expect(page.getByText(title, { exact: true })).toHaveCount(0);
});

test('a token that arrives after leaving the person opens no stream', async ({ page }) => {
  await login(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let asked = 0;
  await page.route('**/inbox-token', async (route) => {
    asked++;
    await held;
    await route.continue().catch(() => {});
  });
  await page.goto(`/subscribers/${id}`);
  await expect.poll(() => asked).toBe(1);
  await openPage(page, 'Notifications', 'Overview');
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  release();
  await page.waitForTimeout(500);
  expect(await control(page)).toMatchObject({ open: 0, reads: 0 });
});

test('a late answer for an old token cannot close the new inbox', async ({ page }) => {
  await login(page);
  await control(page, { messages: [{ subject: title }], hold: true });
  await page.goto(`/subscribers/${id}`);
  await expect.poll(async () => (await control(page)).waiting).toBe(true);
  await control(page, { expire: true });
  const inbox = inboxOf(page);
  await inbox.getByRole('button', { name: 'Reconnect', exact: true }).click({ timeout: 15000 });
  await expect(inbox.getByText(title, { exact: true })).toBeVisible();
  await control(page, { release: true });
  await page.waitForTimeout(300);
  await expect(inbox.getByText(title, { exact: true })).toBeVisible();
  await expect(inbox.getByText('Access to this inbox has ended')).toHaveCount(0);
  expect(await control(page)).toMatchObject({ issued: 2, open: 1 });
});

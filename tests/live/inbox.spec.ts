import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { openDeveloperView } from './developer-view';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

test('live subscriber inbox shows a delivery as it arrives and keeps what was read', async ({
  page,
}) => {
  test.skip(!process.env.E2E_ACCEPTANCE, 'Requires a disposable Flare stack');
  const id = randomUUID().slice(0, 8);
  const subscriberId = `inbox-reader-${id}`;
  const subject = `Live inbox message ${id}`;
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  await page.goto('/login');
  await page.getByLabel('Work email').fill(process.env.E2E_EMAIL!);
  try {
    await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_PASSWORD!);
  } catch {
    throw new Error('Could not fill the acceptance password');
  }
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await openDeveloperView(page);
  const headers = { Origin: new URL(page.url()).origin };
  const send = async (path: string, data: object) => {
    const response = await page.request.post(`/api/${path}`, { headers, data });
    expect(response.status(), path).toBe(201);
  };
  await send('subscribers', { subscriberId });
  const connected = await (await page.request.get('/api/integrations')).json();
  if (!connected.data.some((row: { channel: string }) => row.channel === 'in_app'))
    await send('integrations', {
      identifier: 'inbox',
      name: 'Inbox',
      provider: 'flare',
      channel: 'in_app',
      credentials: {},
    });
  await send('workflows', {
    workflowId: `inbox-${id}`,
    name: `Inbox ${id}`,
    steps: [
      {
        stepId: 'inbox',
        name: 'Inbox',
        type: 'in_app',
        controlValues: { subject, body: '<b>Plain</b> text' },
      },
    ],
  });
  try {
    await page.goto(`/subscribers/${subscriberId}`);
    const inbox = page.getByRole('region', { name: 'In-app inbox', exact: true });
    await expect(inbox.getByText('Live', { exact: true })).toBeVisible();
    await expect(inbox.getByText('0 unread', { exact: true })).toBeVisible();
    await send('events/trigger', { name: `inbox-${id}`, to: subscriberId });
    await expect(inbox.getByText(subject, { exact: true })).toBeVisible({ timeout: 8000 });
    await expect(inbox.getByText('<b>Plain</b> text', { exact: true })).toBeVisible();
    await expect(inbox.getByText('1 unread', { exact: true })).toBeVisible();
    await inbox.getByRole('button', { name: new RegExp(`^${subject}`) }).click();
    await expect(inbox.getByText('0 unread', { exact: true })).toBeVisible();
    await page.reload();
    await expect(inbox.getByText(subject, { exact: true })).toBeVisible();
    await expect(inbox.getByText('0 unread', { exact: true })).toBeVisible();

    const access = await (
      await page.request.get(`/api/subscribers/${subscriberId}/inbox-token`)
    ).json();
    const forged = await page.request.get(`${access.backendUrl}/inbox/notifications`, {
      headers: { Authorization: `Bearer ${access.token.slice(0, -4)}AAAA` },
    });
    expect(forged.status(), 'A changed token').toBe(401);
    expect(failures).toEqual([]);
  } finally {
    await page.request.delete(`/api/workflows/inbox-${id}`, { headers });
  }
});

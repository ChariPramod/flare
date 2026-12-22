import { expect, test, type Page } from '@playwright/test';
import { fixtureUrl } from './origins';
import { startInDeveloperView } from './workspace-view';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function login(page: Page) {
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await button(page, 'Sign in').click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}

test.beforeEach(async ({ page, request }) => {
  await request.post(`${fixtureUrl}/reset`);
  await request.post(`${fixtureUrl}/fixtures/settings`);
  await login(page);
});

test('sends an invitation again and revokes another', async ({ page }) => {
  await page.goto('/team');
  await button(page, 'Resend the invitation to viewer@example.test').click();
  const ready = page.getByRole('dialog');
  await expect(ready.getByRole('heading', { name: 'New link ready' })).toBeVisible();
  await expect(ready.getByText('The earlier link no longer works.')).toBeVisible();
  await expect(ready.getByText(/invite\?token=/)).toBeVisible();
  await button(page, 'Done').click();
  await button(page, 'Revoke the invitation to viewer@example.test').click();
  await button(page, 'Revoke invitation').click();
  await expect(button(page, 'Revoke the invitation to viewer@example.test')).toBeHidden();
  await expect(button(page, 'Revoke the invitation to admin@example.test')).toBeVisible();
});

test('changes your name and shows a refusal of your password', async ({ page }) => {
  await page.goto('/settings');
  await button(page, 'Change name').click();
  await page.getByLabel('Name', { exact: true }).fill('Ana Renamed');
  await button(page, 'Save name').click();
  await expect(page.locator('#profile').getByText('Ana Renamed')).toBeVisible();

  await button(page, 'Change password').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Current password').fill('wrong');
  await dialog.getByLabel('New password').fill('short');
  await button(page, 'Change password').click();
  await expect(dialog.getByText('Use at least 12 characters.')).toBeVisible();
  await dialog.getByLabel('New password').fill('a-much-longer-password');
  await button(page, 'Change password').click();
  await expect(dialog.getByText('The password is not correct.')).toBeVisible();
  await dialog.getByLabel('Current password').fill('browser-test-password');
  await button(page, 'Change password').click();
  await expect(dialog).toBeHidden();
  await expect(
    page
      .getByRole('region', { name: 'Notifications' })
      .getByText('2 other devices were signed out.'),
  ).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Where you are signed in' }).getByRole('listitem'),
  ).toHaveCount(1);
  expect(page.url()).not.toContain('password');
});

test('signs out one device, then all others', async ({ page }) => {
  await page.goto('/settings');
  const devices = page.getByRole('region', { name: 'Where you are signed in' });
  const rows = devices.getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('This device');
  await expect(rows.first().getByRole('button')).toHaveCount(0);
  await devices.getByRole('button', { name: /^Sign out Safari on iPhone/ }).click();
  await expect(rows).toHaveCount(2);
  await button(page, 'Sign out all others').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out all others' }).click();
  await expect(rows).toHaveCount(1);
  await expect(button(page, 'Sign out all others')).toBeHidden();
});

test('replaces the recovery codes and shows them once', async ({ page }) => {
  await page.goto('/settings');
  await expect(button(page, 'Get new codes')).toBeHidden();
  await button(page, 'Set up two-factor').click();
  await page.getByLabel('Current password').fill('browser-test-password');
  await button(page, 'Set up authenticator').click();
  await page.getByLabel('Six-digit code').first().click();
  await page.keyboard.type('123456');
  await button(page, 'I’ve saved my codes').click();
  await button(page, 'Get new codes').click();
  await page.getByLabel('Current password').fill('browser-test-password');
  await page.getByLabel('Authenticator or recovery code').fill('999999');
  await button(page, 'Replace my codes').click();
  await expect(page.getByText('A valid MFA or recovery code is required')).toBeVisible();
  await page.getByLabel('Authenticator or recovery code').fill('123456');
  await button(page, 'Replace my codes').click();
  const codes = page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem');
  await expect(codes).toHaveCount(10);
  await expect(codes.first()).toHaveText('browser-renewed-0');
  await button(page, 'I’ve saved my codes').click();
  await expect(page.getByText('browser-renewed-0')).toHaveCount(0);
});

test('creates a read-only key with an expiry and addresses', async ({ page }) => {
  await page.goto('/api-keys?create=1');
  await page.getByLabel('Name', { exact: true }).fill('Reports');
  await page.getByRole('combobox', { name: /Permission/ }).click();
  await page.getByRole('option', { name: 'Read only', exact: true }).click();
  await page.getByRole('combobox', { name: /Expires/ }).click();
  await page.getByRole('option', { name: 'In 30 days', exact: true }).click();
  await expect(page.getByRole('combobox', { name: /Expires/ })).toBeFocused();
  const addresses = page.getByLabel('Works from');
  await addresses.fill('office');
  await addresses.press('Enter');
  await expect(page.getByText(/^office is not valid/).first()).toBeVisible();
  await addresses.press('Backspace');
  await addresses.press('Backspace');
  await expect(page.getByRole('button', { name: 'Remove office' })).toHaveCount(0);
  await addresses.fill('203.0.113.0/24');
  await addresses.press('Enter');
  const sent = page.waitForRequest(
    (request) => request.url().endsWith('/api/platform/api-keys') && request.method() === 'POST',
  );
  await button(page, 'Create key').click();
  const body = (await sent).postDataJSON();
  expect(body).toMatchObject({
    name: 'Reports',
    permission: 'read_only',
    allowed_ips: ['203.0.113.0/24'],
  });
  const days = (Date.parse(body.expires_at) - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(29);
  expect(days).toBeLessThan(31.1);
  await expect(page.getByRole('heading', { name: 'Save your API key' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Read your emails' })).toBeVisible();
  await expect(page.getByRole('tabpanel')).toContainText(`fetch('${fixtureUrl}/emails'`);
  expect(page.url()).not.toContain('fl_');
  await button(page, 'I’ve saved my key').click();
  await expect(page.getByRole('row').filter({ hasText: 'Reports' })).toContainText(
    '203.0.113.0/24',
  );
});

test('a publishing key keeps its expiry and addresses, in one request', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('api-keys'))
      posts.push(new URL(request.url()).pathname);
  });
  await page.goto('/api-keys?create=1');
  await page.getByLabel('Name', { exact: true }).fill('Deployment');
  await page.getByRole('combobox', { name: /Permission/ }).click();
  await page.getByRole('option', { name: 'Full access', exact: true }).click();
  await page.getByRole('checkbox', { name: /Allow publication/ }).check();
  await page.getByRole('combobox', { name: /Expires/ }).click();
  await page.getByRole('option', { name: 'In 30 days', exact: true }).click();
  await expect(page.getByRole('combobox', { name: /Expires/ })).toBeFocused();
  const addresses = page.getByLabel('Works from');
  await addresses.fill('203.0.113.0/24');
  await addresses.press('Enter');
  const sent = page.waitForRequest((request) => request.method() === 'POST');
  await button(page, 'Create key').click();
  expect((await sent).postDataJSON()).toMatchObject({
    allow_publish: true,
    allowed_ips: ['203.0.113.0/24'],
    expires_at: expect.any(String),
  });
  await expect(page.getByRole('heading', { name: 'Save your API key' })).toBeVisible();
  expect(posts).toEqual(['/api/platform/api-keys']);
});

test('ended keys say how they ended and lead to the key that replaced them', async ({ page }) => {
  await page.goto('/api-keys');
  await page.getByRole('radio', { name: /^Ended/ }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Autumn import' })).toContainText('Expired');
  const rotated = page.getByRole('row').filter({ hasText: 'Old shop server' });
  await expect(rotated).toContainText('Revoked');
  await rotated.click();
  const panel = page.getByRole('dialog', { name: 'Old shop server', exact: true });
  await expect(panel.getByRole('region', { name: 'Usage' })).toContainText('3 failed');
  await expect(panel.getByRole('link', { name: '422 on POST /v1/emails' })).toBeVisible();
  for (const name of ['Revoke', 'Edit', 'Rotate']) await expect(button(page, name)).toHaveCount(0);
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await rotated.getByRole('link', { name: /^fl_shopserv/ }).click();
  await expect(page.getByRole('heading', { name: 'Shop server', exact: true })).toBeVisible();
});

test('shows the usage of a key, edits, rotates and revokes it', async ({ page }) => {
  await page.goto('/api-keys');
  await page.getByRole('row').filter({ hasText: 'Shop server' }).click();
  await expect(page).toHaveURL(/key=/);
  const usage = page.getByRole('region', { name: 'Usage' });
  await expect(usage).toContainText('1,240 in total, 3 failed');
  await expect(usage.getByRole('link', { name: '422 on POST /v1/emails' })).toHaveAttribute(
    'href',
    /\/logs\?log=/,
  );
  await button(page, 'Edit').click();
  await page.getByLabel('Name', { exact: true }).fill('Shop');
  await button(page, 'Save changes').click();
  await expect(page.getByRole('heading', { name: 'Shop', exact: true })).toBeVisible();

  await button(page, 'Rotate').click();
  await page.getByRole('combobox', { name: /Keep the old key working for/ }).click();
  await page.getByRole('option', { name: 'Seven days', exact: true }).click();
  const sent = page.waitForRequest((request) => request.url().endsWith('/rotate'));
  await button(page, 'Create new key').click();
  expect((await sent).postDataJSON()).toEqual({ overlap: '7 days' });
  await expect(page.getByRole('heading', { name: 'Save your new API key' })).toBeVisible();
  await expect(page.getByText(/^The old key works until/)).toBeVisible();
  await button(page, 'I’ve saved my key').click();
  const rows = page.getByRole('row').filter({ hasText: 'Shop' });
  await expect(rows).toHaveCount(2);

  await rows.last().click();
  await button(page, 'Rotate').click();
  await button(page, 'Create new key').click();
  await expect(page.getByText('This API key was already rotated.')).toBeVisible();
  await button(page, 'Cancel').click();
  await button(page, 'Revoke').click();
  await button(page, 'Revoke key').click();
  await expect(rows).toHaveCount(1);
});

test('filters, pages and exports the audit log', async ({ page }) => {
  await page.goto('/settings');
  const log = page.getByRole('region', { name: 'Audit log' });
  await expect(log.getByText('created the domain “shop0.example.test”')).toBeVisible();
  await expect(log.getByText('API key “Shop server” created the API key “Key 1”')).toBeVisible();
  await expect(log.getByRole('listitem')).toHaveCount(15);
  await log.getByRole('button', { name: 'Show older changes' }).click();
  await expect(log.getByRole('listitem')).toHaveCount(20);
  await log.getByRole('combobox', { name: 'Type of change' }).click();
  await page.getByRole('option', { name: 'API keys', exact: true }).click();
  await expect(log.getByRole('listitem')).toHaveCount(10);
  await expect(log.getByText(/created the domain/)).toHaveCount(0);
  const download = page.waitForEvent('download');
  const asked = page.waitForRequest((request) => request.url().includes('/audit-logs/export'));
  await log.getByRole('button', { name: 'Export CSV' }).click();
  expect((await asked).url()).toContain('action=api_key');
  expect((await download).suggestedFilename()).toBe('flare-audit-log.csv');
  await log.getByRole('combobox', { name: 'Type of change' }).click();
  await page.getByRole('option', { name: 'Team and accounts', exact: true }).click();
  await expect(log.getByText('No change matches')).toBeVisible();
  await log.getByRole('button', { name: 'Show every change' }).click();
  await expect(log.getByRole('listitem')).toHaveCount(20);
});

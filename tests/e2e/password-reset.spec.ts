import { expect, test } from '@playwright/test';
import { fixtureUrl } from './origins';

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

test('asks for a reset link from the sign-in page', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page).toHaveURL(/\/reset$/);
  const email = page.getByLabel('Work email', { exact: true });
  await email.fill('not an address');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(email).toHaveAttribute('aria-invalid', 'true');
  await expect(email).toHaveAccessibleDescription('Enter a valid email address.');
  await email.fill('someone@example.test');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('main').getByRole('status')).toContainText(
    'If an account uses this address, we sent a link',
  );
  await expect(email).toHaveCount(0);
});

test('reports a request that could not be made and keeps the address', async ({ page }) => {
  await page.route('**/api/auth/password-reset', (route) =>
    route.fulfill({ status: 429, json: { message: 'Rate limit exceeded' } }),
  );
  await page.goto('/reset');
  const email = page.getByLabel('Work email', { exact: true });
  await email.fill('someone@example.test');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Rate limit exceeded');
  await expect(email).toHaveValue('someone@example.test');
});

test('sets a new password and returns to sign in', async ({ page }) => {
  await page.goto('/reset?token=browser-reset-token-that-still-works');
  const password = page.getByLabel('New password', { exact: true });
  const confirmation = page.getByLabel('Confirm new password', { exact: true });
  const save = page.getByRole('button', { name: 'Change password' });
  await password.fill('short');
  await confirmation.fill('short');
  await save.click();
  await expect(password).toHaveAttribute('aria-invalid', 'true');
  await password.fill('a-long-new-password');
  await confirmation.fill('another-long-password');
  await save.click();
  await expect(confirmation).toHaveAccessibleDescription('The two passwords do not match.');
  await confirmation.fill('a-long-new-password');
  await save.click();
  await expect(page).toHaveURL(/\/login\?reason=password-changed$/);
  await expect(page.getByRole('main').getByRole('status')).toContainText('Password changed');
});

test('explains a link that no longer works and offers a new one', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/reset?token=browser-reset-token-that-has-expired');
  await page.getByLabel('New password', { exact: true }).fill('a-long-new-password');
  await page.getByLabel('Confirm new password', { exact: true }).fill('a-long-new-password');
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'This link no longer works',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole('link', { name: 'Request a new link' }).click();
  await expect(page).toHaveURL(/\/reset$/);
  await expect(page.getByLabel('Work email', { exact: true })).toBeVisible();
});

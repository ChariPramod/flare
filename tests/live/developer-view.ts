import { expect, type Page } from '@playwright/test';

export async function openDeveloperView(page: Page) {
  await page
    .getByRole('group', { name: 'Dashboard view' })
    .getByRole('button', { name: 'Developer', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}

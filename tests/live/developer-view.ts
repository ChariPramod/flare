import { expect, type Page } from '@playwright/test';

export async function openDeveloperView(page: Page) {
  await page.addLocatorHandler(page.getByRole('dialog', { name: /^Welcome to Flare/ }), (dialog) =>
    dialog.getByRole('button', { name: 'Not now' }).click(),
  );
  await page
    .getByRole('group', { name: 'Dashboard view' })
    .getByRole('button', { name: 'Developer', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}

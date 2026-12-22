import type { Locator, Page } from '@playwright/test';

export const testerId = '00000000-0000-4000-8000-0000000000aa';
export const tourSeen = { name: `flare-tour:${testerId}`, value: '{"seen":true}' };

export async function startInDeveloperView(page: Page) {
  await page.addInitScript((key) => {
    try {
      if (!localStorage.getItem(key)) localStorage.setItem(key, 'developer');
    } catch {
      return;
    }
  }, `flare-view:${testerId}`);
}

export const pageGroups = ['Notifications', 'Campaigns', 'Email', 'Monitoring', 'Configuration'];

export async function openPageGroup(panel: Page | Locator, name: string) {
  await panel
    .getByRole('group', { name: 'Page groups' })
    .getByRole('button', { name, exact: true })
    .click();
}

export async function openPage(page: Page, group: string, name: string) {
  await openPageGroup(page, group);
  await page
    .getByRole('navigation', { name: 'Workspace pages' })
    .getByRole('link', { name, exact: true })
    .click();
}

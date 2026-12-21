import type { Page } from '@playwright/test';

export const testerId = '00000000-0000-4000-8000-0000000000aa';

export async function startInDeveloperView(page: Page) {
  await page.addInitScript((key) => {
    try {
      if (!localStorage.getItem(key)) localStorage.setItem(key, 'developer');
    } catch {
      return;
    }
  }, `flare-view:${testerId}`);
}

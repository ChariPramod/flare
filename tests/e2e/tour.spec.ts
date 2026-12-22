import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { fixtureUrl } from './origins';
import { platformIds } from './platform-fixture.js';
import { startInDeveloperView, testerId } from './workspace-view';

const card = (page: Page) => page.locator('[data-slot="tour-card"]');
const heading = (page: Page) => card(page).getByRole('heading');
const memory = (page: Page) =>
  page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>,
    `flare-tour:${testerId}`,
  );
const ring = (page: Page) => page.locator('[data-slot="tour-ring"][data-open]');
const veil = (page: Page) => page.locator('[data-slot="tour-veil"]');

async function clearOfTheCard(page: Page) {
  await expect(ring(page)).toBeInViewport();
  await expect(async () => {
    const part = (await ring(page).boundingBox())!;
    const over = (await card(page).boundingBox())!;
    expect(part.width).toBeGreaterThan(40);
    expect(part.height).toBeGreaterThan(20);
    expect(
      part.x + part.width <= over.x ||
        part.x >= over.x + over.width ||
        part.y + part.height <= over.y ||
        part.y >= over.y + over.height,
    ).toBe(true);
  }).toPass();
}

async function start(page: Page, request: APIRequestContext) {
  await request.post(`${fixtureUrl}/fixtures/platform`, { data: {} });
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/overview$/);
}

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

test.describe('on the first visit', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('Flare offers the tour once and walks from page to page', async ({ page, request }) => {
    await start(page, request);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Flare, Browser' });
    await expect(welcome).toBeVisible();
    await expect(welcome.getByRole('radio', { name: /Build with the API/ })).toBeChecked();
    await welcome.getByRole('button', { name: 'Start the tour' }).click();
    await expect(heading(page)).toHaveText('Overview');
    const blur = await page
      .locator('[data-slot="tour-veil"]')
      .evaluate((veil) => getComputedStyle(veil).backdropFilter);
    expect(blur).toContain('blur');

    await card(page).getByRole('button', { name: 'Next page' }).click();
    await expect(heading(page)).not.toHaveText('Overview');
    await expect(page).not.toHaveURL(/\/overview$/);
    await page.keyboard.press('ArrowLeft');
    await expect(page).toHaveURL(/\/overview$/);
    await expect(heading(page)).toHaveText('Overview');

    await card(page).getByRole('button', { name: 'Jump to another part' }).click();
    await page.getByRole('menuitem', { name: 'Email', exact: true }).click();
    await expect(page).toHaveURL(/\/emails$/);
    await expect(heading(page)).toHaveText('Emails');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(card(page).getByRole('button', { name: 'Next page' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/overview$/);
    await expect(card(page)).toHaveCount(0);
    await expect(veil(page)).toHaveCount(0);
    expect(await memory(page)).toEqual({
      seen: true,
      paused: { view: 'developer', page: 'emails' },
    });

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
    await page.waitForTimeout(1200);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Help', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Continue the tour' }).click();
    await expect(page).toHaveURL(/\/emails$/);
    await expect(heading(page)).toHaveText('Emails');
  });

  test('browser Back and Exit leave the tour for the homepage', async ({ page, request }) => {
    await start(page, request);
    await page.getByRole('dialog').getByRole('button', { name: 'Start the tour' }).click();
    await expect(heading(page)).toHaveText('Overview');
    const next = card(page).getByRole('button', { name: 'Next page' });
    const place = await next.boundingBox();
    await next.click();
    await expect(page).toHaveURL(/\/workflows$/);
    await clearOfTheCard(page);
    const entries = await page.evaluate(() => history.length);
    for (const path of ['subscribers', 'topics', 'activity']) {
      await next.click();
      await expect(page).toHaveURL(new RegExp(`/${path}$`));
      await clearOfTheCard(page);
    }
    expect(await next.boundingBox()).toEqual(place);
    expect(await page.evaluate(() => history.length)).toBe(entries);

    await page.goBack();
    await expect(page).toHaveURL(/\/overview$/);
    await expect(card(page)).toHaveCount(0);
    await expect(veil(page)).toHaveCount(0);

    await page.getByRole('button', { name: 'Help', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Continue the tour' }).click();
    await expect(page).toHaveURL(/\/activity$/);
    await card(page).getByRole('button', { name: 'Exit', exact: true }).click();
    await expect(page).toHaveURL(/\/overview$/);
    await expect(card(page)).toHaveCount(0);
    await expect(veil(page)).toHaveCount(0);
  });

  test('declining the tour is remembered', async ({ page, request }) => {
    await start(page, request);
    await page.getByRole('dialog').getByRole('button', { name: 'Not now' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await memory(page)).toEqual({ seen: true });
  });
});

test('a page explains itself, and Settings explains the open part', async ({ page, request }) => {
  await start(page, request);
  await page.goto('/emails');
  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Explain this page' }).click();
  await expect(card(page)).toContainText('1 of');
  await clearOfTheCard(page);
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/emails$/);

  await page.goto('/settings/api?tour=1');
  await expect(heading(page)).toHaveText('Send from your code');
  await expect(page).toHaveURL(/\/settings\/api$/);
  await page.keyboard.press('ArrowRight');
  await expect(heading(page)).toHaveText('Or send over SMTP');
});

test('the tour scrolls the page and never the frame around it', async ({ page, request }) => {
  await start(page, request);
  await page.goto(`/domains/${platformIds.domain}?tour=1`);
  await expect(card(page)).toBeVisible();
  const absent = 'dmarc';
  for (const [index, part] of ['records', 'actions', 'health', absent, 'settings'].entries()) {
    await expect(card(page)).toContainText(`${index + 1} of 5`);
    if (part !== absent)
      await expect(page.locator(`[data-tour~="domains-${part}"]`)).toBeInViewport();
    await clearOfTheCard(page);
    expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
    await page.keyboard.press('ArrowRight');
  }
});

test('the tour fits a phone and shows each part above its card', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page, request);
  await page.goto('/emails?tour=1');
  await expect(card(page)).toBeVisible();
  await expect(async () => {
    const box = (await card(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(391);
    expect(box.y + box.height).toBeLessThanOrEqual(845);
  }).toPass();
  for (let step = 0; step < 2; step++) {
    await clearOfTheCard(page);
    const part = (await ring(page).boundingBox())!;
    expect(part.y + part.height).toBeLessThanOrEqual((await card(page).boundingBox())!.y);
    await page.keyboard.press('ArrowRight');
  }
});

test('an object names what it is connected to and links to it', async ({ page, request }) => {
  const domain = platformIds.domain;
  await request.post(`${fixtureUrl}/fixtures/connections`, {
    data: {
      kind: 'domain',
      id: domain,
      name: 'mail.acme.test',
      status: 'verified',
      data: [
        {
          kind: 'email',
          id: null,
          parent_id: null,
          name: null,
          status: null,
          at: null,
          count: 1,
          more: false,
          filter: { domain_id: domain },
        },
        {
          kind: 'webhook',
          id: null,
          parent_id: null,
          name: null,
          status: null,
          at: null,
          count: 0,
          more: false,
          filter: null,
        },
      ],
    },
  });
  await start(page, request);
  await page.goto(`/domains/${domain}`);
  const connections = page.getByRole('region', { name: 'Connections' });
  await expect(connections).toContainText('Not yet:');
  await expect(connections.getByRole('link', { name: 'webhooks' })).toHaveAttribute(
    'href',
    /^\/webhooks/,
  );
  await connections.getByRole('link', { name: '1 email', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/emails\\?domain_id=${domain}$`));
  await expect(page.getByRole('main').getByText('mail.acme.test').first()).toBeVisible();
});

import { expect, test, type Locator, type Page } from '@playwright/test';
import { startInDeveloperView } from './workspace-view';
import { fixtureUrl } from './origins';
import { answerReceivedSearch } from './sending-fixture.js';

async function login(page: Page) {
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/overview$/);
}

function rulesPanel(page: Page) {
  return page.getByRole('group', { name: 'Forwarding rules', exact: true });
}

function rowsOnAPage(panel: Locator, size: number) {
  return panel.getByRole('button', { name: `${size} rows on a page`, exact: true });
}

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

test('table page size restores after loading and browser history preserves independent pages', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/inbound-pagination`);
  await login(page);
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/platform/emails/receiving/rules', async (route) => {
    await ready;
    await route.continue();
  });
  await page.goto('/inbound?page=2&forwarding_page=3&forwarding_page_size=10');
  const panel = rulesPanel(page);
  await expect(panel.locator('[aria-busy="true"]').first()).toBeVisible();
  await expect(rowsOnAPage(panel, 10)).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('forwarding_page')).toBe('3');
  release();
  await expect(panel.locator('tbody tr')).toHaveCount(10);
  await expect(rowsOnAPage(panel, 10)).toBeVisible();
  await expect(panel.getByText('21–30 of 31', { exact: true })).toBeVisible();
  await expect(
    panel.getByRole('rowheader', { name: 'forward-21@example.test', exact: true }),
  ).toBeVisible();

  await rowsOnAPage(panel, 10).click();
  await page.getByRole('menuitemradio', { name: '50 a page', exact: true }).click();
  await expect(panel.locator('tbody tr')).toHaveCount(31);
  expect(new URL(page.url()).searchParams.get('page')).toBe('2');
  expect(new URL(page.url()).searchParams.get('forwarding_page_size')).toBe('50');
  expect(new URL(page.url()).searchParams.has('forwarding_page')).toBe(false);
  await page.goBack();
  await expect(rowsOnAPage(panel, 10)).toBeVisible();
  await expect(panel.getByText('21–30 of 31', { exact: true })).toBeVisible();
  await page.goForward();
  await expect(rowsOnAPage(panel, 50)).toBeVisible();
  await expect(panel.locator('tbody tr')).toHaveCount(31);
  await page.reload();
  await expect(rowsOnAPage(panel, 50)).toBeVisible();
  await expect(panel.locator('tbody tr')).toHaveCount(31);
  await expect(
    page.getByRole('table', { name: 'Received email', exact: true }).locator('tbody tr'),
  ).toHaveCount(11);
});

test('search distinguishes unmatched queries and clearing restores rows and keyboard focus', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/inbound-pagination`);
  await login(page);
  await page.goto('/inbound?forwarding_page=2&forwarding_page_size=10');
  const panel = rulesPanel(page);
  const search = panel.getByRole('searchbox', { name: 'Search forwarding rules…', exact: true });
  await expect(panel.locator('tbody tr')).toHaveCount(10);
  await search.fill('no-such-recipient');
  await expect(panel.getByRole('heading', { name: 'No matching results' })).toBeVisible();
  await expect(
    panel.getByRole('status').filter({ hasText: '0 matches from 31 loaded results' }),
  ).toHaveCount(1);
  await expect(panel.getByRole('heading', { name: 'No forwarding rule yet' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Clear search and show all', exact: true }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(panel.locator('tbody tr')).toHaveCount(10);
  await expect(panel.getByText('1–10 of 31', { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('forwarding_q')).toBe(false);
  expect(new URL(page.url()).searchParams.get('forwarding_page_size')).toBe('10');

  await search.fill('forward-31');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(
    panel.getByRole('status').filter({ hasText: '1 match from 31 loaded results' }),
  ).toHaveCount(1);
  await panel.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(search).toBeFocused();
  await expect(panel.locator('tbody tr')).toHaveCount(10);
});

test('empty tables explain the empty state and invalid restored sizes fall back safely', async ({
  page,
}) => {
  await login(page);
  await page.goto('/inbound?forwarding_page=999&forwarding_page_size=-1');
  const panel = rulesPanel(page);
  await expect(panel.getByRole('heading', { name: 'No forwarding rule yet' })).toBeVisible();
  await expect(panel.getByRole('table')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /rows on a page$/ })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Previous page', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Next page', exact: true })).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has('forwarding_page')).toBe(false);
});

test('shrinking data clamps a restored page without losing its chosen size', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/inbound-pagination`);
  await login(page);
  let limit = 31;
  await page.route('**/api/platform/emails/receiving/rules', async (route) => {
    const response = await route.fetch();
    const rules = await response.json();
    await route.fulfill({ response, json: { ...rules, data: rules.data.slice(0, limit) } });
  });
  await page.goto('/inbound?forwarding_page=4&forwarding_page_size=10');
  const panel = rulesPanel(page);
  await expect(panel.getByText('31–31 of 31', { exact: true })).toBeVisible();
  limit = 12;
  await page.reload();
  await expect(panel.locator('tbody tr')).toHaveCount(2);
  await expect(panel.getByText('11–12 of 12', { exact: true })).toBeVisible();
  await expect(rowsOnAPage(panel, 10)).toBeVisible();
  expect(new URL(page.url()).searchParams.get('forwarding_page')).toBe('2');
});

test('received email is searched on the server and page controls fit a phone', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/fixtures/inbound-pagination`);
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/inbound?page=2&forwarding_page_size=10');
  const messages = page.getByRole('group', { name: 'Received email', exact: true });
  await expect(messages.locator('tbody tr')).toHaveCount(11);
  await expect(messages.getByRole('button', { name: /rows on a page$/ })).toHaveCount(0);
  await answerReceivedSearch(page);
  const search = messages.getByRole('searchbox', { name: 'Search received email…', exact: true });
  await search.fill('Received 061');
  await expect(messages.locator('tbody tr')).toHaveCount(1);
  await expect(messages.locator('tbody tr')).toContainText('Received 061');
  await expect(page).toHaveURL(/q=Received\+061/);
  await search.fill('nothing like this');
  await expect(messages.getByRole('heading', { name: 'No matching results' })).toBeVisible();
  await messages.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(messages.locator('tbody tr')).toHaveCount(50);
  expect(new URL(page.url()).search).toBe('?forwarding_page_size=10');
  await expect(
    rulesPanel(page).getByRole('button', { name: 'Next page', exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

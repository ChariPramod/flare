import { expect, test, type Page, type Response } from '@playwright/test';
import { openPageGroup, pageGroups, startInDeveloperView } from './workspace-view';
import { textContrast } from './contrast';
import { fixtureUrl, webUrl } from './origins';

async function login(page: Page) {
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}

const fades = [
  'opacity',
  'color',
  'background-color',
  'border-color',
  'outline-color',
  'box-shadow',
  'fill',
  'stroke',
];

async function expectNoPageOverflow(page: Page) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) -
            document.documentElement.clientWidth,
        ),
      { message: `${new URL(page.url()).pathname} fits the viewport` },
    )
    .toBeLessThanOrEqual(1);
}

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

test('headings and body share the local text face and figures use the local mono face', async ({
  page,
}) => {
  const fontResponses: Response[] = [];
  page.on('response', (response) => {
    if (new URL(response.url()).pathname.endsWith('.woff2')) fontResponses.push(response);
  });
  await page.goto('/login');
  const typography = await page.evaluate(async () => {
    await document.fonts.ready;
    const firstFamily = (value: string) => value.split(',')[0]!.trim().replace(/["']/g, '');
    const mono = getComputedStyle(document.documentElement).getPropertyValue('--font-mono');
    await document.fonts.load(`13px ${mono}`);
    return {
      heading: firstFamily(getComputedStyle(document.querySelector('h1')!).fontFamily),
      mono: firstFamily(mono),
      body: firstFamily(getComputedStyle(document.body).fontFamily),
      loaded: Array.from(document.fonts)
        .filter((font) => font.status === 'loaded')
        .map((font) => firstFamily(font.family)),
    };
  });
  expect(typography.heading).toBeTruthy();
  expect(typography.body).toBeTruthy();
  expect(typography.heading).toBe(typography.body);
  expect(typography.mono).toBeTruthy();
  expect(typography.mono).not.toBe(typography.body);
  expect(typography.loaded).toContain(typography.body);
  expect(typography.loaded).toContain(typography.mono);
  expect(fontResponses.length).toBeGreaterThanOrEqual(2);
  for (const response of fontResponses) {
    expect(new URL(response.url()).origin).toBe(new URL(page.url()).origin);
    expect(response.ok()).toBe(true);
    expect((await response.body()).byteLength).toBeGreaterThan(0);
  }
});

test('login, invitations and public preferences fit narrow screens and keep forms usable', async ({
  page,
}) => {
  await login(page);
  const contact = await page.request.post('/api/contacts', {
    headers: { Origin: webUrl },
    data: {
      email: 'a-long-recipient-address-for-mobile-preferences@example.test',
      first_name: 'Alex',
    },
  });
  expect(contact.ok()).toBe(true);
  await page.context().clearCookies();
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [url, heading] of [
      ['/login', 'Welcome back'],
      ['/invite?token=editorial-invitation', 'Join Browser test workspace'],
      ['/preferences/browser-fixture-link', 'Email preferences'],
    ]) {
      await page.goto(url!);
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      await expectNoPageOverflow(page);
    }
  }
  await page.setViewportSize({ width: 320, height: 844 });
  await page.getByRole('checkbox', { name: /Unsubscribe from all marketing emails/ }).check();
  await page.getByRole('button', { name: 'Save preferences', exact: true }).click();
  await expect(
    page
      .getByRole('main')
      .getByRole('status')
      .filter({ hasText: 'Your preferences have been saved' }),
  ).toBeVisible();
  await expectNoPageOverflow(page);
});

test('every sidebar module renders in both themes without overflow on desktop and mobile', async ({
  page,
}) => {
  test.setTimeout(180000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  const pages: string[] = [];
  for (const group of pageGroups) {
    await openPageGroup(page, group);
    pages.push(
      ...(await page
        .getByRole('navigation', { name: 'Workspace pages' })
        .getByRole('link')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href')!))),
    );
  }
  expect(pages).toHaveLength(29);
  expect(new Set(pages).size).toBe(pages.length);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => localStorage.setItem('flare-theme', value), theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 960 });
      for (const url of pages) {
        await test.step(`${url} at ${width}px in ${theme}`, async () => {
          const response = await page.goto(url);
          expect(response?.ok(), url).toBe(true);
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
          await expect(page.locator('#main-content h1').first()).toBeVisible();
          await expectNoPageOverflow(page);
        });
      }
    }
  }
  expect(errors).toEqual([]);
});

test('populated tables and the workflow content editor remain usable across screen sizes', async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(90000);
  await request.post(`${fixtureUrl}/fixtures/inbound-pagination`);
  await login(page);
  const workflow = await page.request.post('/api/workflows', {
    headers: { Origin: webUrl },
    data: {
      workflowId: 'editorial-responsive-welcome',
      name: 'Customer welcome · Email and Inbox',
      steps: [
        {
          stepId: 'email',
          name: 'A personal welcome',
          type: 'email',
          controlValues: { subject: 'Welcome aboard', body: '<p>Your workspace is ready.</p>' },
        },
      ],
    },
  });
  expect(workflow.ok()).toBe(true);
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 960 });
    await page.goto('/inbound');
    await expect(
      page.getByRole('table', { name: 'Received email', exact: true }).locator('tbody tr'),
    ).toHaveCount(50);
    await expectNoPageOverflow(page);
    const rules = page.getByRole('group', { name: 'Forwarding rules', exact: true });
    if (width === 390) await page.goto('/inbound?forwarding_page_size=10');
    else {
      await rules.getByRole('button', { name: '25 rows on a page', exact: true }).click();
      await page.getByRole('menuitemradio', { name: '10 a page', exact: true }).click();
    }
    await expect(rules.locator('tbody tr')).toHaveCount(10);
    await rules.getByRole('button', { name: 'Next page', exact: true }).click();
    await expect(rules.getByText('11–20 of 31', { exact: true })).toBeVisible();
    await expectNoPageOverflow(page);

    await page.goto('/workflows/editorial-responsive-welcome');
    await expect(
      page.getByRole('heading', { name: 'Customer welcome · Email and Inbox', exact: true }),
    ).toBeVisible();
    if (width < 900) await page.getByRole('button', { name: /^Step 1.*personal welcome/ }).click();
    await page.getByRole('tab', { name: 'Content', exact: true }).click();
    await page.getByRole('button', { name: /^All settings as JSON/ }).click();
    const editor = page.getByRole('textbox', { name: 'Editor content', exact: true });
    await expect(editor).toBeVisible();
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`workflow-${width}.png`), fullPage: true });
    if (width < 900) await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeVisible();
    await expectNoPageOverflow(page);
    if (width === 1440) {
      const theme = page.getByRole('button', { name: 'Toggle color theme', exact: true });
      await theme.click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect(page.locator('.monaco-editor.vs-dark')).toBeVisible();
      await expect(editor).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('workflow-dark.png'), fullPage: true });
      await theme.click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await expect(page.locator('.monaco-editor.vs')).toBeVisible();
    }
  }
});

test('public entry text stays readable in both themes and honors reduced motion', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/login');
  const submit = page.getByRole('button', { name: 'Sign in', exact: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const locator of [
      page.getByRole('heading', { name: 'Welcome back', exact: true }),
      page.getByText('Sign in to your workspace.', { exact: true }),
      page.getByText('New here? Your workspace owner can invite you.', { exact: true }),
      submit,
    ]) {
      await expect
        .poll(() => textContrast(locator), { message: `${theme} entry text contrast` })
        .toBeGreaterThanOrEqual(4.5);
    }
    const motion = await submit.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
        transitions: style.transitionProperty.split(',').map((name) => name.trim()),
        animation: style.animationName,
      };
    });
    expect(motion.reduced).toBe(true);
    expect(motion.transitions.filter((name) => !fades.includes(name))).toEqual([]);
    expect(motion.animation).toBe('none');
  }
});

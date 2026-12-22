import { expect, test, type Page } from '@playwright/test';
import { startInDeveloperView } from './workspace-view';
import { fixtureUrl, webUrl } from './origins';

test.beforeEach(async ({ request, page }) => {
  await request.post(`${fixtureUrl}/reset`);
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
});

const headers = { Origin: webUrl };
const inApp = (name: string, controlValues = {}) => ({
  stepId: name.toLowerCase(),
  name,
  type: 'in_app',
  controlValues: { body: name, ...controlValues },
});

async function makeWorkflow(page: Page, workflowId: string, steps: Record<string, unknown>[]) {
  const made = await page.request.post('/api/workflows', {
    headers,
    data: { workflowId, name: 'Trial has started', steps },
  });
  expect(made.ok()).toBe(true);
}

async function makeAutomation(page: Page) {
  const contact = await page.request.post('/api/contacts', {
    headers,
    data: { email: 'buyer@example.test' },
  });
  expect(contact.ok()).toBe(true);
  const made = await page.request.post('/api/automations', {
    headers,
    data: {
      identifier: 'thank-a-buyer',
      name: 'Thank a buyer',
      enabled: true,
      definition: {
        trigger: 'bought',
        entry: 'pause',
        steps: [
          { id: 'pause', name: 'Give them a moment', type: 'wait', seconds: 60, next: 'plan' },
          {
            id: 'plan',
            name: 'Is it a paid plan?',
            type: 'condition',
            condition: { '==': [{ var: 'event.plan' }, 'pro'] },
            then: 'late',
            else: null,
          },
          { id: 'late', name: 'Wait a day', type: 'wait', seconds: 86400, next: null },
        ],
      },
    },
  });
  expect(made.ok()).toBe(true);
  return (await made.json()) as { id: string };
}

const order = (page: Page) =>
  page
    .locator('.react-flow__node-step [data-step]')
    .evaluateAll((all) =>
      all
        .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
        .map((step) => (step as HTMLElement).innerText.split('\n')[1]),
    );

test('steps are moved, duplicated and removed by keyboard, and undone', async ({ page }) => {
  await makeWorkflow(page, 'keyboard-steps', [inApp('One'), inApp('Two'), inApp('Three')]);
  await page.goto('/workflows/keyboard-steps');
  await page.getByRole('button', { name: /^Step 1.*One/ }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('button', { name: /^Step 2.*Two/ })).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => order(page)).toEqual(['Two', 'One', 'Three']);
  await expect(page.getByRole('button', { name: /^Step 1.*Two/ })).toBeFocused();
  await page.keyboard.press('ControlOrMeta+d');
  await expect.poll(() => order(page)).toEqual(['Two', 'Two copy', 'One', 'Three']);
  await expect(page.getByRole('button', { name: /^Step 2.*Two copy/ })).toBeFocused();
  await page.keyboard.press('Delete');
  await expect.poll(() => order(page)).toEqual(['Two', 'One', 'Three']);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => order(page)).toEqual(['Two', 'Two copy', 'One', 'Three']);
});

test('a simulation sends nothing and names the step, the field and the value', async ({ page }) => {
  await makeWorkflow(page, 'simulate-steps', [
    inApp('Hello', { body: 'Trial {{ payload.trial }}' }),
    inApp('Pro', { skip: { '!=': [{ var: 'payload.plan' }, 'pro'] } }),
  ]);
  const triggers: string[] = [];
  page.on('request', (sent) => {
    if (sent.url().includes('events/trigger')) triggers.push(sent.url());
  });
  await page.goto('/workflows/simulate-steps');
  await expect(page.getByText('Only if payload.plan is pro', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Test workflow', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Test workflow', exact: true });
  await panel.getByRole('button', { name: 'Simulate', exact: true }).click();
  const result = panel.getByRole('region', { name: 'Result', exact: true });
  await expect(result).toContainText('Would fail');
  await expect(result).toContainText('payload.trial');
  await expect(result).toContainText('Skipped, because its condition was not met');
  await panel.getByRole('button', { name: /^Use it in your code/ }).click();
  await expect(panel.locator('pre').filter({ hasText: 'await fetch(' })).toContainText(
    'simulate-steps',
  );
  await panel.getByRole('radio', { name: 'cURL', exact: true }).click();
  await expect(panel.locator('pre').filter({ hasText: 'curl' })).toContainText('simulate-steps');
  await result.getByRole('button', { name: 'Edit this step', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue(
    'Trial {{ payload.trial }}',
  );
  expect(triggers).toEqual([]);
});

test('a waiting run is found by its status and cancelled from its drawer', async ({
  page,
  request,
}) => {
  await makeWorkflow(page, 'progress-fixture', [inApp('Hello')]);
  await request.post(`${fixtureUrl}/fixtures/activity`);
  await page.goto('/workflows/progress-fixture?tab=runs');
  const table = page.getByRole('table', { name: 'Runs of this workflow', exact: true });
  await expect(table.locator('tbody tr')).toHaveCount(3);
  await page.getByRole('button', { name: 'Running', exact: true }).click();
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await table.locator('tbody tr').click();
  const run = page.getByRole('dialog', { name: /^Run for / });
  await expect(run).toContainText('Wait two days');
  await run.getByRole('button', { name: 'Cancel run', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Cancel the run', exact: true })
    .click();
  await expect(run.getByText('Cancelled', { exact: true }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(run).toBeHidden();
  await expect(page).not.toHaveURL(/run=/);
});

test('a phone gets a list of steps and edits one in a drawer', async ({ page }) => {
  await makeWorkflow(page, 'phone-steps', [inApp('One'), inApp('Two')]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/workflows/phone-steps');
  await expect(page.getByRole('button', { name: /^Step 1.*One/ })).toBeVisible();
  await expect(page.locator('.react-flow')).toHaveCount(0);
  await page.getByRole('button', { name: 'Actions for Two', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Move up/ }).click();
  await page.getByRole('button', { name: /^Step 1.*Two/ }).click();
  const drawer = page.getByRole('dialog', { name: 'Two', exact: true });
  await drawer.getByLabel('Step name', { exact: true }).fill('First of all');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^Step 1.*First of all/ })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
});

test('an automation is simulated, copied, stopped and shows its results', async ({ page }) => {
  const { id } = await makeAutomation(page);
  await page.goto(`/automations/${id}`);
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Active');
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Test automation', exact: true });
  await expect
    .poll(() =>
      panel
        .locator('[data-slot="dialog-footer"]')
        .evaluate((footer) => Math.round(innerHeight - footer.getBoundingClientRect().bottom)),
    )
    .toBe(0);
  await panel.getByRole('button', { name: 'Simulate', exact: true }).click();
  await expect(panel.getByRole('region', { name: 'Result', exact: true })).toContainText(
    'Would wait 1 minute',
  );
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await page.getByRole('tab', { name: 'Results', exact: true }).click();
  await expect(page.getByText('No results yet', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Stop', exact: true }).click();
  const stop = page.getByRole('dialog', { name: 'Stop this automation?', exact: true });
  await stop.getByRole('radio', { name: /^Cancel runs now/ }).click();
  const stopped = page.waitForRequest((sent) => sent.url().endsWith(`/automations/${id}/stop`));
  await stop.getByRole('button', { name: 'Stop automation', exact: true }).click();
  expect((await stopped).postDataJSON()).toEqual({ drain: false });
  await expect(page.locator('[data-slot="page-status"]')).toHaveText('Paused');
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Thank a buyer copy', exact: true }),
  ).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(id));
});

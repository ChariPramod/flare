import { expect, test, type Dialog, type Page } from '@playwright/test';
import { openPage, startInDeveloperView } from './workspace-view';
import { fixtureUrl, webUrl } from './origins';

const headers = { Origin: webUrl };
async function login(page: Page) {
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email', { exact: true }).fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/overview$/);
}
async function workflow(page: Page, id = 'draft-workflow') {
  const response = await page.request.post('/api/workflows', {
    headers,
    data: {
      workflowId: id,
      name: `Draft workflow ${id}`,
      steps: [
        {
          stepId: 'welcome',
          name: 'Welcome email',
          type: 'email',
          controlValues: { subject: 'Hello', body: '<p>Saved email</p>' },
        },
        {
          stepId: 'inbox',
          name: 'Inbox follow-up',
          type: 'in_app',
          controlValues: { body: 'Saved Inbox' },
        },
      ],
    },
  });
  expect(response.ok()).toBe(true);
}
async function layout(page: Page) {
  expect(
    (
      await page.request.post('/api/layouts', {
        headers,
        data: {
          identifier: 'draft-layout',
          name: 'Draft layout',
          html: '<main>{{{body}}}</main>',
          translations: false,
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/layouts/draft-layout');
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(
    '<main>{{{body}}}</main>',
  );
}
async function template(page: Page, identifier: string) {
  const response = await page.request.post('/api/templates', {
    headers,
    data: {
      name: identifier,
      identifier,
      content: { subject: `Original ${identifier}`, html: '<p>Original template</p>' },
    },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()) as { id: string };
}
async function openStepJson(page: Page) {
  await page.getByRole('tab', { name: 'Content', exact: true }).click();
  const section = page.getByRole('button', { name: /^All settings as JSON/ });
  if ((await section.getAttribute('aria-expanded')) === 'false') await section.click();
}
async function replaceMonaco(page: Page, text: string) {
  const editor = page.getByRole('textbox', { name: 'Editor content', exact: true });
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText(text);
}
function nextDialog(page: Page, action: (dialog: Dialog) => Promise<void>) {
  const handle = async (dialog: Dialog) => {
    try {
      await action(dialog);
    } finally {
      page.off('dialog', handle);
    }
  };
  // Keep the listener registered until the protocol command has handled the
  // dialog; removing the final listener first can race automatic dismissal.
  page.on('dialog', handle);
}
async function openVersions(page: Page) {
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Versions', exact: true }).click();
}
async function openVersion(page: Page, version: number) {
  await openVersions(page);
  await page.getByRole('button', { name: `Open version ${version}`, exact: true }).click();
}
async function addLanguage(page: Page, locale: string) {
  await page.getByRole('button', { name: 'Add a language', exact: true }).click();
  await page.getByLabel('Language', { exact: true }).fill(locale);
  await page.getByRole('button', { name: 'Add language', exact: true }).click();
}
const unsaved = (page: Page) => page.getByRole('group', { name: 'Changes not saved' });
const problem = (page: Page) => page.locator('[data-slot="banner-body"][data-tone="red"]');
async function choose(page: Page, label: string, option: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}
function acceptNextDialog(page: Page) {
  nextDialog(page, async (dialog) => {
    expect(dialog.type()).toBe('confirm');
    await dialog.accept();
  });
}

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/reset`);
});

test('layout drafts survive failed saves and guarded navigation, restore through history and discard explicitly', async ({
  page,
}) => {
  await login(page);
  await layout(page);
  const content = '<main>Private unsaved layout {{{body}}}</main>';
  await page.getByLabel('Layout HTML', { exact: true }).fill(content);
  await page.route('**/api/layouts/draft-layout', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({ status: 503, json: { message: 'Layout save unavailable' } })
      : route.continue(),
  );
  await page.getByRole('button', { name: 'Save layout version' }).click();
  await expect(problem(page)).toContainText('Layout save unavailable');
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(content);
  nextDialog(page, (dialog) => dialog.dismiss());
  await openPage(page, 'Email', 'Emails');
  await expect(page).toHaveURL(/\/layouts\/draft-layout$/);
  acceptNextDialog(page);
  await openPage(page, 'Email', 'Emails');
  await expect(page).toHaveURL(/\/emails$/);
  await page.goBack();
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(content);
  expect(
    await page.evaluate(() =>
      [...Object.values(localStorage), ...Object.values(sessionStorage)].some((value) =>
        value.includes('Private unsaved layout'),
      ),
    ),
  ).toBe(false);
  await unsaved(page).getByRole('button', { name: 'Discard', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Discard changes', exact: true })
    .click();
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(
    '<main>{{{body}}}</main>',
  );
  await expect(unsaved(page)).toHaveCount(0);
});

test('typing a language is inert, and unsaved texts are kept by workflow and language', async ({
  page,
}) => {
  await login(page);
  await workflow(page);
  await workflow(page, 'other-workflow');
  await page.goto('/translations');
  await choose(page, 'Translation workflow', 'Draft workflow draft-workflow');
  const english = page.getByLabel('greeting in American English', { exact: true });
  const french = page.getByLabel('greeting in French (France)', { exact: true });
  await page.getByLabel('New key', { exact: true }).fill('greeting');
  await page.getByRole('button', { name: 'Add key', exact: true }).click();
  await expect(english).toBeFocused();
  await english.fill('Unsaved hello');
  await page.getByRole('button', { name: 'Add a language', exact: true }).click();
  await page.getByLabel('Language', { exact: true }).fill('french');
  await page.getByRole('button', { name: 'Add language', exact: true }).click();
  await expect(page.getByText(/^Write a language and a country/)).toBeVisible();
  await page.getByLabel('Language', { exact: true }).fill('fr_FR');
  nextDialog(page, (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Add language', exact: true }).click();
  await expect(english).toHaveValue('Unsaved hello');
  await expect(page).not.toHaveURL(/fr_FR/);
  await page.getByRole('button', { name: 'Save American English', exact: true }).click();
  await expect(unsaved(page)).toHaveCount(0);

  await addLanguage(page, 'fr_FR');
  await french.fill('Bonjour non enregistré');
  await page.route('**/api/platform/translations/draft-workflow/fr_FR', (route) =>
    route.fulfill({ status: 503, json: { message: 'Texts cannot be saved' } }),
  );
  await page.getByRole('button', { name: 'Save French (France)', exact: true }).click();
  await expect(problem(page)).toContainText('Texts cannot be saved');
  await expect(french).toHaveValue('Bonjour non enregistré');
  acceptNextDialog(page);
  await page.getByRole('button', { name: /^American English/ }).click();
  await expect(english).toHaveValue('Unsaved hello');
  await english.fill('Changed hello');
  acceptNextDialog(page);
  await choose(page, 'Translation workflow', 'Draft workflow other-workflow');
  await expect(page.getByText('No texts yet', { exact: true })).toBeVisible();
  await choose(page, 'Translation workflow', 'Draft workflow draft-workflow');
  await expect(english).toHaveValue('Changed hello');
  acceptNextDialog(page);
  await addLanguage(page, 'fr_FR');
  await expect(french).toHaveValue('Bonjour non enregistré');
  await page.unroute('**/api/platform/translations/draft-workflow/fr_FR');
  await page.getByRole('button', { name: 'Save French (France)', exact: true }).click();
  await expect(unsaved(page)).toHaveCount(0);
  await expect(french).toHaveValue('Bonjour non enregistré');
});

test('templates retain raw JSON and field edits across version selection and failed save', async ({
  page,
}) => {
  await login(page);
  const created = await page.request.post('/api/templates', {
    headers,
    data: {
      name: 'Draft template',
      identifier: 'draft-template',
      content: { subject: 'Saved subject', html: '<p>Saved template</p>' },
    },
  });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  await page.goto(`/templates/${id}`);
  await page.getByLabel('Subject', { exact: true }).fill('Unsaved template subject');
  await page.getByLabel('Variable fallbacks (JSON)', { exact: true }).fill('{"unfinished":');
  acceptNextDialog(page);
  await openVersion(page, 1);
  await expect(page.getByLabel('Subject', { exact: true })).toHaveValue('Saved subject');
  await page.getByRole('button', { name: 'Back to the draft', exact: true }).click();
  await expect(page.getByLabel('Subject', { exact: true })).toHaveValue('Unsaved template subject');
  await expect(page.getByLabel('Variable fallbacks (JSON)', { exact: true })).toHaveValue(
    '{"unfinished":',
  );
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(problem(page)).toBeVisible();
  await page.getByLabel('Variable fallbacks (JSON)', { exact: true }).fill('{}');
  await page.route(`**/api/platform/templates/${id}`, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 503, json: { message: 'Template save unavailable' } })
      : route.continue(),
  );
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(problem(page)).toContainText('Template save unavailable');
  await expect(page.getByLabel('Subject', { exact: true })).toHaveValue('Unsaved template subject');
});

test('workflow raw JSON survives tabs, steps and history and still prevents saving hidden invalid content', async ({
  page,
}) => {
  await login(page);
  await workflow(page);
  await page.goto('/workflows/draft-workflow');
  await openStepJson(page);
  await replaceMonaco(page, '{"unfinished":');
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
  await page.getByRole('tab', { name: 'Configure', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: /^Step 2.*Inbox follow-up/ }).click();
  await openStepJson(page);
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('Saved Inbox');
  await page.getByRole('button', { name: /^Step 1.*Welcome email/ }).click();
  await openStepJson(page);
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('unfinished');
  acceptNextDialog(page);
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Workflows', exact: true })
    .click();
  await expect(page).toHaveURL(/\/workflows$/);
  await page.goBack();
  await openStepJson(page);
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('unfinished');
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
  await replaceMonaco(page, '{"subject":"New subject","body":"<p>Valid draft</p>"}');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText('Revision 2', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Discard changes', exact: true })).toHaveCount(0);
});

test('failed environment switch preserves draft and a successful switch clears it', async ({
  page,
}) => {
  await login(page);
  await layout(page);
  await page
    .getByLabel('Layout HTML', { exact: true })
    .fill('<main>Keep after switch failure {{{body}}}</main>');
  let fail = true;
  await page.route('**/api/session/switch', (route) =>
    fail
      ? route.fulfill({ status: 503, json: { message: 'Workspace switch unavailable' } })
      : route.continue(),
  );
  acceptNextDialog(page);
  await page.getByLabel('Environment', { exact: true }).selectOption({ label: 'Production' });
  await expect(problem(page)).toContainText('Workspace switch unavailable');
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(
    /Keep after switch failure/,
  );
  fail = false;
  acceptNextDialog(page);
  await page.getByLabel('Environment', { exact: true }).selectOption({ label: 'Production' });
  await expect(page).toHaveURL(/\/layouts$/);
  await page.getByLabel('Environment', { exact: true }).selectOption({ label: 'Development' });
  await expect(
    page.getByLabel('Environment', { exact: true }).locator('option:checked'),
  ).toHaveText('Development');
  await page.getByRole('link', { name: 'Draft layout', exact: true }).click();
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(
    '<main>{{{body}}}</main>',
  );
});

test('re-entering an editor keeps controls locked until its pending save finishes', async ({
  page,
}) => {
  await login(page);
  await layout(page);
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = false;
  await page.route('**/api/layouts/draft-layout', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    started = true;
    await delayed;
    return route.continue();
  });
  await page.getByLabel('Layout HTML', { exact: true }).fill('<main>Submitted {{{body}}}</main>');
  await page.getByRole('button', { name: 'Save layout version' }).click();
  await expect.poll(() => started).toBe(true);
  acceptNextDialog(page);
  await openPage(page, 'Email', 'Emails');
  await expect(page).toHaveURL(/\/emails$/);
  await page.goBack();
  const html = page.getByLabel('Layout HTML', { exact: true });
  await expect(html).toBeDisabled();
  release();
  await expect(page.getByText('Version 2 · draft-layout', { exact: true })).toBeVisible();
  await expect(html).toHaveValue('<main>Submitted {{{body}}}</main>');
  await expect(html).toBeEnabled();
  await expect(unsaved(page)).toHaveCount(0);
});

test('accepted layout saves stay visible if the follow-up read fails', async ({ page }) => {
  await login(page);
  await layout(page);
  let written = false;
  await page.route('**/api/layouts/draft-layout', async (route) => {
    if (route.request().method() === 'PUT') {
      const response = await route.fetch();
      written = true;
      return route.fulfill({ response });
    }
    if (written)
      return route.fulfill({ status: 503, json: { message: 'Version refresh unavailable' } });
    return route.continue();
  });
  await page
    .getByLabel('Layout HTML', { exact: true })
    .fill('<article>Accepted changes {{{body}}}</article>');
  await page.getByRole('button', { name: 'Save layout version', exact: true }).click();
  await expect(problem(page)).toContainText('Version refresh unavailable');
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(
    '<article>Accepted changes {{{body}}}</article>',
  );
  await expect(unsaved(page)).toHaveCount(0);
});

test('an accepted save survives a failed refresh after an intervening server read', async ({
  page,
}) => {
  await login(page);
  await layout(page);
  const submitted = '<main>My accepted edit {{{body}}}</main>';
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = false;
  let failReads = false;
  await page.route('**/api/layouts/draft-layout', async (route) => {
    if (route.request().method() === 'PUT') {
      started = true;
      await delayed;
      const response = await route.fetch();
      failReads = true;
      return route.fulfill({ response });
    }
    return failReads
      ? route.fulfill({ status: 503, json: { message: 'Accepted version refresh unavailable' } })
      : route.continue();
  });
  await page.getByLabel('Layout HTML', { exact: true }).fill(submitted);
  await page.getByRole('button', { name: 'Save layout version', exact: true }).click();
  await expect.poll(() => started).toBe(true);
  expect(
    (
      await page.request.put('/api/layouts/draft-layout', {
        headers,
        data: {
          identifier: 'draft-layout',
          name: 'Draft layout',
          html: '<main>Intervening server version {{{body}}}</main>',
          translations: false,
        },
      })
    ).ok(),
  ).toBe(true);
  await page.clock.install();
  await page.clock.fastForward(11_000);
  acceptNextDialog(page);
  await openPage(page, 'Email', 'Emails');
  await expect(page).toHaveURL(/\/emails$/);
  await page.goBack();
  await expect(page.getByText('Version 2 · draft-layout', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Layout HTML', { exact: true })).toBeDisabled();
  release();
  await expect(problem(page)).toContainText('Accepted version refresh unavailable');
  await expect(page.getByLabel('Layout HTML', { exact: true })).toBeEnabled();
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(submitted);
  await expect(unsaved(page)).toHaveCount(0);
});

test('a successful newer server read supersedes the just-accepted editor snapshot', async ({
  page,
}) => {
  await login(page);
  await layout(page);
  const newer = '<main>Newer server edit {{{body}}}</main>';
  await page.route('**/api/layouts/draft-layout', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const response = await route.fetch();
    expect(
      (
        await page.request.put('/api/layouts/draft-layout', {
          headers,
          data: {
            identifier: 'draft-layout',
            name: 'Draft layout',
            html: newer,
            translations: false,
          },
        })
      ).ok(),
    ).toBe(true);
    return route.fulfill({ response });
  });
  await page.getByLabel('Layout HTML', { exact: true }).fill('<main>My edit {{{body}}}</main>');
  await page.getByRole('button', { name: 'Save layout version', exact: true }).click();
  await expect(page.getByText('Version 3 · draft-layout', { exact: true })).toBeVisible();
  await expect(unsaved(page)).toHaveCount(0);
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(newer);
});

test('duplicate step identifiers cannot overwrite another step’s invalid JSON draft', async ({
  page,
}) => {
  await login(page);
  await workflow(page);
  await page.goto('/workflows/draft-workflow');
  await openStepJson(page);
  await replaceMonaco(page, '{"firstDraft":');
  await page.getByRole('button', { name: /^Step 2.*Inbox follow-up/ }).click();
  await openStepJson(page);
  await replaceMonaco(page, '{"secondDraft":');
  await page.getByRole('button', { name: /^Step 1.*Welcome email/ }).click();
  await page.getByRole('tab', { name: 'Configure', exact: true }).click();
  await page.getByLabel('Step identifier', { exact: true }).fill('inbox');
  await expect(page.getByLabel('Step identifier', { exact: true })).toHaveValue('welcome');
  await expect(
    page.getByText('Each step needs a unique identifier. Your draft was kept.', { exact: true }),
  ).toBeVisible();
  await openStepJson(page);
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('firstDraft');
  await page.getByRole('button', { name: /^Step 2.*Inbox follow-up/ }).click();
  await openStepJson(page);
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('secondDraft');
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
});

test('clearing and retyping a step identifier preserves its unfinished JSON', async ({ page }) => {
  await login(page);
  await workflow(page);
  await page.goto('/workflows/draft-workflow');
  await openStepJson(page);
  await replaceMonaco(page, '{"renamedDraft":');
  await page.getByRole('tab', { name: 'Configure', exact: true }).click();
  await page.getByLabel('Step identifier', { exact: true }).fill('');
  await expect(page.getByLabel('Step identifier', { exact: true })).toHaveValue('');
  await page.getByLabel('Step identifier', { exact: true }).fill('renamed-step');
  await openStepJson(page);
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('renamedDraft');
  await page.getByRole('button', { name: /^Step 2.*Inbox follow-up/ }).click();
  await page.getByRole('button', { name: /^Step 1.*Welcome email/ }).click();
  await openStepJson(page);
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('renamedDraft');
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
});

test('workspace changes warn about drafts retained on a different page', async ({ page }) => {
  await login(page);
  await layout(page);
  await page
    .getByLabel('Layout HTML', { exact: true })
    .fill('<main>Retained draft {{{body}}}</main>');
  acceptNextDialog(page);
  await openPage(page, 'Notifications', 'Overview');
  await expect(page).toHaveURL(/\/overview$/);
  nextDialog(page, async (dialog) => {
    expect(dialog.message()).toContain('drafts kept on other pages');
    await dialog.dismiss();
  });
  await page.getByLabel('Environment', { exact: true }).selectOption({ label: 'Production' });
  await expect(
    page.getByLabel('Environment', { exact: true }).locator('option:checked'),
  ).toHaveText('Development');
  await page.goBack();
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(
    '<main>Retained draft {{{body}}}</main>',
  );
});

test('an accepted draft fallback retires when refreshed server content is observed', async ({
  page,
}) => {
  await login(page);
  await layout(page);
  const original = '<main>{{{body}}}</main>';
  const accepted = '<main>Accepted version two {{{body}}}</main>';
  await page.getByLabel('Layout HTML', { exact: true }).fill(accepted);
  await page.getByRole('button', { name: 'Save layout version', exact: true }).click();
  await expect(page.getByText('Version 2 · draft-layout', { exact: true })).toBeVisible();
  await expect(unsaved(page)).toHaveCount(0);
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(accepted);

  // Another editor legitimately restores the earlier content in a new version.
  const restored = await page.request.put('/api/layouts/draft-layout', {
    headers,
    data: {
      identifier: 'draft-layout',
      name: 'Draft layout',
      html: original,
      translations: false,
    },
  });
  expect(restored.ok()).toBe(true);
  // Query data stays fresh for ten seconds. Advance that clock so returning to
  // the editor actually reads the other editor's new server revision.
  await page.clock.install();
  await page.clock.fastForward(11_000);
  await openPage(page, 'Email', 'Emails');
  await expect(page).toHaveURL(/\/emails$/);
  await page.goBack();
  await expect(page.getByText('Version 3 · draft-layout', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(original);
  await expect(unsaved(page)).toHaveCount(0);
});

test('a delayed template save cannot change the version URL of another editor', async ({
  page,
}) => {
  await login(page);
  const first = await template(page, 'first-template');
  const second = await template(page, 'second-template');
  await page.goto(`/templates/${first.id}`);
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = false;
  await page.route(`**/api/platform/templates/${first.id}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    started = true;
    await delayed;
    return route.continue();
  });
  await page.getByLabel('Subject', { exact: true }).fill('Accepted first template');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect.poll(() => started).toBe(true);
  acceptNextDialog(page);
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Templates', exact: true })
    .click();
  await page.locator('#main-content').getByRole('link', { name: 'second-template' }).click();
  await openVersion(page, 1);
  await expect(page).toHaveURL(new RegExp(`/templates/${second.id}\\?version=1$`));
  const refreshed = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      response.url().endsWith(`/api/templates/${second.id}?version=1`),
  );
  release();
  await (await refreshed).finished();
  // Let the invalidation promise and its save continuation finish rendering.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(page).toHaveURL(new RegExp(`/templates/${second.id}\\?version=1$`));
  await expect(page.getByText(/^This is version 1/)).toBeVisible();
  await expect(page.getByLabel('Subject', { exact: true })).toHaveValue('Original second-template');
});

test('using an old template version again never replaces that historical content', async ({
  page,
}) => {
  await login(page);
  const { id } = await template(page, 'historical-template');
  await page.goto(`/templates/${id}`);
  const subject = page.getByLabel('Subject', { exact: true });
  await subject.fill('Accepted new version');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(unsaved(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  const publish = page.getByRole('dialog');
  await publish.getByLabel('What changed').fill('A clearer subject');
  await publish.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Version 2 · historical-template', { exact: true })).toBeVisible();

  await openVersions(page);
  await expect(page.getByRole('dialog').getByText('A clearer subject')).toBeVisible();
  await page.getByRole('button', { name: 'Open version 1', exact: true }).click();
  await expect(subject).toHaveValue('Original historical-template');
  await expect(subject).not.toBeEditable();
  await page.getByRole('button', { name: 'Use this version again', exact: true }).click();
  await page.getByRole('button', { name: 'Put it in the draft', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/templates/${id}$`));
  await expect(subject).toHaveValue('Original historical-template');
  await expect(subject).toBeEditable();
  await expect(
    page.getByText('Draft, version 2 is published · historical-template', { exact: true }),
  ).toBeVisible();
  await openVersion(page, 2);
  await expect(subject).toHaveValue('Accepted new version');
  await expect(unsaved(page)).toHaveCount(0);
});

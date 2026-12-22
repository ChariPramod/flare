import { expect, test, type Page } from '@playwright/test';
import { fixtureUrl, webUrl } from './origins';
import { startInDeveloperView } from './workspace-view';

const headers = { Origin: webUrl };
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const picture = (name: string) => ({ name, mimeType: 'image/png', buffer: pixel });

async function send(page: Page, method: 'post' | 'put' | 'patch', path: string, data: unknown) {
  const response = await page.request[method](`/api/${path}`, { headers, data });
  expect(response.ok(), `${method} ${path} ${await response.text()}`).toBe(true);
  return response.json();
}
async function template(page: Page, name: string, html = '<p>Hello {{first_name}}</p>') {
  const alias = name.toLowerCase().replaceAll(' ', '-');
  const { id } = await send(page, 'post', 'platform/templates', {
    name,
    alias,
    subject: 'Hello',
    html,
  });
  await send(page, 'post', `platform/templates/${id}/publish`, { note: 'First one' });
  return id as string;
}
async function workflow(page: Page, id: string, controlValues = {}) {
  await send(page, 'post', 'workflows', {
    workflowId: id,
    name: `Workflow ${id}`,
    steps: [
      {
        stepId: 'email',
        name: 'Email',
        type: 'email',
        controlValues: { subject: 'Hello', body: '<p>Hi</p>', ...controlValues },
      },
    ],
  });
}
async function menu(page: Page, item: string) {
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

test.beforeEach(async ({ page, request }) => {
  await request.post(`${fixtureUrl}/reset`);
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email', { exact: true }).fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/overview$/);
});

test('a deleted template can be undone at once or brought back later', async ({ page }) => {
  await template(page, 'Order receipt');
  await template(page, 'Welcome note');
  await page.goto('/templates');
  const list = page.getByRole('list', { name: 'Templates' });
  await expect(list.getByRole('link')).toHaveCount(2);
  await page.getByRole('searchbox', { name: 'Search templates' }).fill('receipt');
  await expect(list.getByRole('link')).toHaveCount(1);
  await expect(page).toHaveURL(/q=receipt/);
  const remove = async () => {
    await page.getByRole('button', { name: 'More for Order receipt', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete “Order receipt”?' });
    await expect(dialog).toContainText('No campaign, automation or workflow sends this template');
    await dialog.getByRole('button', { name: 'Delete template', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  };
  await remove();
  await expect(list).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(list.getByRole('link')).toHaveCount(1);
  await remove();
  await page.goto('/templates?show=deleted');
  await page.getByRole('button', { name: 'Bring back Order receipt', exact: true }).click();
  await expect(page.getByText('No deleted templates', { exact: true })).toBeVisible();
  await page.goto('/templates');
  await expect(list.getByRole('link')).toHaveCount(2);
});

test('a template that a campaign will send cannot be deleted and says which one', async ({
  page,
}) => {
  const id = await template(page, 'Order receipt');
  await page.route(`**/api/platform/templates/${id}/usage`, (route) =>
    route.fulfill({
      json: {
        object: 'template_usage',
        campaigns: [{ id: 'c1', name: 'Friday news', status: 'scheduled', version: 1 }],
        automations: [],
        workflows: [],
        last_30_days: { sent: 200, delivered: 190, opened: 100, clicked: 20 },
      },
    }),
  );
  await page.goto(`/templates/${id}`);
  await menu(page, 'Where it is used');
  const usage = page.getByRole('dialog', { name: 'Where it is used' });
  await expect(usage.getByRole('link', { name: 'Friday news' })).toBeVisible();
  await expect(usage).toContainText('95%');
  await page.keyboard.press('Escape');
  await menu(page, 'Delete');
  const dialog = page.getByRole('dialog', { name: 'This template is in use' });
  await expect(dialog.getByRole('link', { name: 'Friday news' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Delete template' })).toHaveCount(0);
});

test('two versions can be compared line by line', async ({ page }) => {
  const id = await template(page, 'Order receipt', '<h1>Old title</h1>');
  await send(page, 'patch', `platform/templates/${id}`, { html: '<h1>New title</h1>' });
  await send(page, 'post', `platform/templates/${id}/publish`, { note: 'New title' });
  await page.goto(`/templates/${id}`);
  await menu(page, 'Versions');
  await expect(page.getByRole('dialog')).toContainText('First one');
  await page
    .getByRole('button', { name: 'Compare version 1 with version 2', exact: true })
    .first()
    .click();
  const changes = page.getByRole('region', { name: 'Changes in HTML' });
  await expect(changes).toContainText('Removed: <h1>Old title</h1>');
  await expect(changes).toContainText('Added: <h1>New title</h1>');
});

test('a test email starts filled in, is sent once and names what had no value', async ({
  page,
}) => {
  const id = await template(page, 'Order receipt', '<p>{{first_name}}</p>\n<p>{{order}}</p>');
  await page.goto(`/templates/${id}`);
  await page.getByRole('button', { name: 'Send a test', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Send a test' });
  await expect(dialog.getByLabel('first_name', { exact: true })).toHaveValue('Alex');
  await expect(dialog.getByText('tester@example.test')).toBeVisible();
  await dialog.getByLabel('From', { exact: true }).fill('');
  await dialog.getByRole('button', { name: 'Send test', exact: true }).click();
  await expect(dialog).toContainText('Enter the sender address.');
  await dialog.getByLabel('From', { exact: true }).fill('news@example.test');
  await dialog.getByLabel('order', { exact: true }).fill('');
  const keys: (string | undefined)[] = [];
  let fail = true;
  await page.route(`**/api/platform/templates/${id}/test`, (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    if (!fail) return route.continue();
    fail = false;
    return route.fulfill({ status: 503, json: { message: 'Sending is paused' } });
  });
  await dialog.getByRole('button', { name: 'Send test', exact: true }).click();
  await expect(dialog).toContainText('Sending is paused');
  await dialog.getByRole('button', { name: 'Send test', exact: true }).click();
  await expect(dialog).toContainText('On its way to tester@example.test');
  await expect(dialog).toContainText('order in line 2 of the HTML');
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
});

test('layouts restore an old version and refuse a delete while a workflow uses them', async ({
  page,
}) => {
  await send(page, 'post', 'layouts', {
    identifier: 'company-frame',
    name: 'Company frame',
    html: '<main>One {{{body}}}</main>',
    translations: false,
  });
  await send(page, 'put', 'layouts/company-frame', {
    identifier: 'company-frame',
    name: 'Company frame',
    html: '<main>Two {{{body}}}</main>',
    translations: false,
  });
  await workflow(page, 'news', { layoutIdentifier: 'company-frame', layoutVersion: 1 });
  await page.goto('/layouts');
  await expect(page.getByRole('row', { name: /Company frame/ })).toContainText('1 workflow');
  await page.getByRole('link', { name: 'Company frame company-frame', exact: true }).click();
  await expect(page.getByText('Still uses version 1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open version 1', exact: true }).click();
  const old = page.getByRole('dialog', { name: 'Version 1' });
  await expect(old.getByLabel('Code of this version')).toHaveValue('<main>One {{{body}}}</main>');
  await old.getByRole('button', { name: 'Restore this version', exact: true }).click();
  await expect(page.getByText('Version 3 · company-frame', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Layout HTML', { exact: true })).toHaveValue(
    '<main>One {{{body}}}</main>',
  );
  await menu(page, 'Delete');
  await expect(page.getByRole('dialog', { name: 'This layout is in use' })).toContainText(
    'Workflow news',
  );
});

test('translations show what is missing, restore a version and keep English', async ({ page }) => {
  await workflow(page, 'news');
  const path = 'platform/translations/news';
  await send(page, 'put', `${path}/en_US`, { entries: { title: 'News', bye: 'Goodbye' } });
  await send(page, 'put', `${path}/fr_FR`, { entries: { title: 'Nouvelles' } });
  await send(page, 'patch', `${path}/fr_FR`, { entries: { title: 'Actualités' } });
  await page.goto('/translations');
  await expect(page.getByRole('row', { name: /Workflow news/ })).toContainText('fr_FR · 1 missing');
  await page.getByRole('link', { name: '1 in Workflow news' }).click();
  await expect(page).toHaveURL(/workflow=news&locale=fr_FR&missing=1/);
  await expect(page.getByLabel('title in French (France)', { exact: true })).toHaveCount(0);
  await page.getByLabel('bye in French (France)', { exact: true }).fill('Au revoir');
  await page.getByRole('button', { name: 'Save French (France)', exact: true }).click();
  await expect(page.getByText('Nothing is missing', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show all texts', exact: true }).click();
  const title = page.getByLabel('title in French (France)', { exact: true });
  await expect(title).toHaveValue('Actualités');
  await menu(page, 'Versions');
  await page.getByRole('button', { name: 'Restore version 1', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(title).toHaveValue('Nouvelles');
  await menu(page, 'Delete this language');
  await page.getByRole('button', { name: 'Delete language', exact: true }).click();
  await expect(page).toHaveURL(/locale=en_US/);
  await expect(page.getByRole('button', { name: /^French/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Versions', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^Delete/ })).toHaveCount(0);
});

test('Production shows layouts and translations read-only and still writes templates', async ({
  page,
}) => {
  await send(page, 'post', 'layouts', {
    identifier: 'company-frame',
    name: 'Company frame',
    html: '<main>{{{body}}}</main>',
    translations: false,
  });
  await page.getByLabel('Environment', { exact: true }).selectOption({ label: 'Production' });
  await expect(
    page.getByLabel('Environment', { exact: true }).locator('option:checked'),
  ).toHaveText('Production');
  await page.goto('/layouts/company-frame');
  await expect(page.getByText(/^Edit layouts in Development\./)).toBeVisible();
  await expect(page.getByLabel('Layout HTML', { exact: true })).not.toBeEditable();
  await page.goto('/translations');
  await expect(page.getByText(/^Edit translations in Development\./)).toBeVisible();
  await page.goto('/templates');
  await page.getByRole('button', { name: 'Create template', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Template name', { exact: true }).fill('Made here');
  await dialog.getByRole('button', { name: 'Create template', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'HTML', exact: true })).toBeEditable();
});

test('images are added by click and paste, retried after a failure and deleted with a warning', async ({
  page,
  request,
}) => {
  await page.goto('/images');
  await expect(page.getByText('No images yet', { exact: true })).toBeVisible();
  const chosen = page.locator('main input[type="file"]');
  await chosen.setInputFiles([picture('logo.png'), picture('banner.png')]);
  const images = page.getByRole('list', { name: 'Images' });
  await expect(images.getByRole('listitem')).toHaveCount(2);
  await page.evaluate(
    ([bytes]) => {
      const data = new DataTransfer();
      data.items.add(
        new File([Uint8Array.from(atob(bytes!), (item) => item.charCodeAt(0))], 'pasted.png', {
          type: 'image/png',
        }),
      );
      document.body.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    },
    [pixel.toString('base64')],
  );
  await expect(images.getByText('pasted.png', { exact: true })).toBeVisible();
  await request.post(`${fixtureUrl}/fixtures/images`, { data: { failures: 1 } });
  await chosen.setInputFiles(picture('late.png'));
  const uploads = page.getByRole('list', { name: 'Uploads' });
  await expect(uploads).toContainText('Images cannot be saved right now.');
  await uploads.getByRole('button', { name: 'Try late.png again', exact: true }).click();
  await expect(uploads).toHaveCount(0);
  await expect(images.getByRole('listitem')).toHaveCount(4);
  await page.getByRole('button', { name: 'More for logo.png', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete “logo.png”?' });
  await expect(confirm).toContainText('Emails you already sent lose this image too');
  await confirm.getByRole('button', { name: 'Delete image', exact: true }).click();
  await expect(images.getByRole('listitem')).toHaveCount(3);
});

test('an image opens from its address with the tag to paste', async ({ page }) => {
  await page.goto('/images');
  await page.locator('main input[type="file"]').setInputFiles(picture('summer-sale.png'));
  await page.getByRole('button', { name: 'Open summer-sale.png', exact: true }).click();
  await expect(page).toHaveURL(/\?image=/);
  await page.reload();
  const panel = page.getByRole('dialog', { name: 'summer-sale.png', exact: true });
  await expect(panel).toContainText('<img src=');
  await expect(panel).toContainText('Browser Tester');
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
});

test('an event is described once, then sent for one contact', async ({ page }) => {
  await send(page, 'post', 'contacts', { email: 'ada@example.test' });
  await page.goto('/automations?view=events');
  await page.getByRole('button', { name: 'Add event', exact: true }).first().click();
  const form = page.getByRole('dialog', { name: 'Add an event', exact: true });
  await form.getByRole('textbox', { name: 'Event name' }).fill('order_paid');
  await form.getByRole('button', { name: 'Add a field', exact: true }).click();
  await form.getByRole('textbox', { name: 'Field', exact: true }).fill('currency');
  await form.getByRole('button', { name: 'Save event', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'order_paid', exact: true });
  await expect(panel).toContainText('No automation listens to it yet.');
  await expect(panel).toContainText('/events/send');
  await expect(page).toHaveURL(/event=order_paid/);
  const sent = page.waitForRequest((request) => request.url().endsWith('/events/send'));
  await panel.getByRole('button', { name: 'Send this event', exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({
    event: 'order_paid',
    payload: { currency: 'XOF' },
  });
  await expect(panel).toContainText('order_paid arrived for ada@example.test');
  await expect(panel).toContainText('No active automation starts with it.');
});

test('the picture block takes an image from the library or a new upload', async ({ page }) => {
  await page.goto('/images');
  await page.locator('main input[type="file"]').setInputFiles(picture('logo.png'));
  await expect(page.getByRole('list', { name: 'Images' }).getByRole('listitem')).toHaveCount(1);
  await page.goto('/templates');
  await page.getByRole('button', { name: 'Create template', exact: true }).click();
  const create = page.getByRole('dialog');
  await create.getByText('Blank', { exact: true }).click();
  await create.getByLabel('Template name', { exact: true }).fill('With a picture');
  await create.getByRole('button', { name: 'Create template', exact: true }).click();
  await page.getByRole('button', { name: 'Add image', exact: true }).click();
  const settings = page.getByRole('complementary', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Choose an image', exact: true }).click();
  await page.getByRole('button', { name: 'Use logo.png', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const address = settings.getByLabel('Image address', { exact: true });
  await expect(address).toHaveValue(new RegExp(`^${fixtureUrl}/i/`));
  const first = await address.inputValue();
  await expect(page.locator(`[data-canvas] img[src="${first}"]`)).toBeVisible();
  await settings.getByRole('button', { name: 'Replace image', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Choose an image' })
    .locator('input[type="file"]')
    .setInputFiles(picture('new.png'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(address).not.toHaveValue(first);
});

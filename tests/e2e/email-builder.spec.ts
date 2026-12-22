import { expect, test, type Page } from '@playwright/test';
import { fixtureUrl, webUrl } from './origins';

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Work email', { exact: true }).fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/home$/);
}
async function create(page: Page, start: string, name = 'Autumn news') {
  await page.goto('/templates');
  await page.getByRole('button', { name: 'Create template', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText(start, { exact: true }).click();
  await dialog.getByLabel('Template name', { exact: true }).fill(name);
  await expect(dialog.getByLabel('Template identifier', { exact: true })).toHaveValue(
    'autumn-news',
  );
  await dialog.getByRole('button', { name: 'Create template', exact: true }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}
const blocks = (page: Page) =>
  page
    .locator('[data-canvas] [data-block]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-block')));
const add = (page: Page, name: string) =>
  page.getByRole('button', { name: `Add ${name}`, exact: true }).click();
const unsaved = (page: Page) => page.getByRole('group', { name: 'Changes not saved' });
const settings = (page: Page) => page.getByRole('complementary', { name: 'Settings' });

test.beforeEach(async ({ request, page }) => {
  await request.post(`${fixtureUrl}/reset`);
  await login(page);
});

test('designs an email by typing, personalizes it and returns to the same design after saving', async ({
  page,
}) => {
  await create(page, 'Blank');
  await add(page, 'heading');
  await page.keyboard.type('Hello ');
  await page.getByRole('toolbar').getByRole('button', { name: 'Insert contact detail' }).click();
  await page.getByRole('menuitem', { name: 'First name', exact: true }).click();
  await expect(page.locator('[data-canvas] [data-field="first_name"]')).toHaveText('First name');
  await settings(page).getByLabel('Instead of first name, write', { exact: true }).fill('friend');
  await add(page, 'text');
  await page.keyboard.type('Plain <i>typed</i> ');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type('strong');
  await add(page, 'button');
  await page.keyboard.type('Read on');
  await expect(page.getByText('2 things to check before sending')).toBeVisible();
  await settings(page).getByLabel('Link', { exact: true }).fill('https://example.test/read');
  await expect(page.getByText('1 thing to check before sending')).toBeVisible();

  await page.getByRole('button', { name: 'Save new version', exact: true }).click();
  await expect(page.getByText('Version 2 · autumn-news', { exact: true })).toBeVisible();
  const id = new URL(page.url()).pathname.split('/').at(-1)!;
  const saved = await (await page.request.get(`/api/templates/${id}`)).json();
  expect(saved.html).toContain('>Hello {{first_name}}</h2>');
  expect(saved.html).toContain('Plain &lt;i&gt;typed&lt;/i&gt; <strong>strong</strong>');
  expect(saved.html).toContain('href="{{{FLARE_UNSUBSCRIBE_URL}}}"');
  expect(saved.text_body).toContain('Read on: https://example.test/read');
  expect(saved.variables).toEqual({ first_name: 'friend' });

  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Button text', exact: true })).toHaveText(
    'Read on',
  );
  expect(await blocks(page)).toEqual(['heading', 'text', 'button', 'footer']);
  await expect(unsaved(page)).toHaveCount(0);
});

test('choosing another block while the link box closes keeps that block chosen', async ({
  page,
}) => {
  await create(page, 'Blank');
  await add(page, 'text');
  await page.keyboard.type('Read the guide');
  const footer = page.getByRole('group', { name: /^Footer block/ });
  const company = settings(page).getByLabel('Company name', { exact: true });
  for (const apply of [true, false]) {
    await page.locator('[data-canvas]').getByRole('textbox', { name: 'Text', exact: true }).click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.getByRole('button', { name: 'Link', exact: true }).click();
    await page.getByLabel('Link address', { exact: true }).fill('https://example.test/guide');
    if (apply) await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await footer.click();
    await expect(page.getByLabel('Link address', { exact: true })).toHaveCount(0);
    await page.waitForTimeout(400);
    await expect(company).toBeVisible();
  }
});

test('blocks can be moved, copied, deleted, dragged and restored', async ({ page }) => {
  await create(page, 'Blank');
  await add(page, 'image');
  await add(page, 'divider');
  await add(page, 'space');
  const image = page.getByRole('group', { name: /^Image block/ });
  await image.focus();
  await page.keyboard.press('Alt+ArrowDown');
  expect(await blocks(page)).toEqual(['divider', 'image', 'spacer', 'footer']);
  await expect(image).toBeFocused();
  await page.keyboard.press('ControlOrMeta+d');
  expect(await blocks(page)).toEqual(['divider', 'image', 'image', 'spacer', 'footer']);
  await page.keyboard.press('Delete');
  expect(await blocks(page)).toEqual(['divider', 'image', 'spacer', 'footer']);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(await blocks(page)).toEqual(['divider', 'image', 'spacer', 'footer']);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  expect(await blocks(page)).toEqual(['divider', 'image', 'image', 'spacer', 'footer']);
  await page
    .getByRole('button', { name: 'Add text', exact: true })
    .dragTo(page.getByRole('group', { name: /^Divider block/ }), {
      targetPosition: { x: 90, y: 2 },
    });
  expect((await blocks(page))[0]).toBe('text');
});

test('the preview runs nothing, shows missing details and offers phone and dark views', async ({
  page,
}) => {
  await create(page, 'Announcement');
  await page.getByRole('radio', { name: 'Preview', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Design preview', exact: true });
  const frame = preview.getByTitle('Email preview');
  await expect(frame).toHaveAttribute('sandbox', '');
  await expect(frame.contentFrame().getByText(/^Hi Alex, say/)).toBeVisible();
  await preview.getByRole('combobox', { name: 'Preview contact' }).click();
  await page.getByRole('option', { name: 'Contact with missing details' }).click();
  await expect(frame.contentFrame().getByText(/^Hi there, say/)).toBeVisible();
  await preview.getByRole('radio', { name: 'Phone', exact: true }).click();
  expect((await frame.boundingBox())!.width).toBeLessThanOrEqual(390);
  const card = frame.contentFrame().locator('.fl-card');
  await expect(card).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await preview.getByRole('radio', { name: 'Dark', exact: true }).click();
  await expect(card).toHaveCSS('background-color', 'rgb(35, 35, 41)');
  await preview.getByRole('radio', { name: 'Plain text', exact: true }).click();
  await expect(preview.locator('pre')).toContainText('Unsubscribe: https://example.test/');
});

test('switching to HTML is confirmed first and a new design can replace HTML', async ({ page }) => {
  await create(page, 'Simple text');
  await page.getByRole('button', { name: 'Edit as HTML', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Switch to HTML?', exact: true });
  await expect(confirm).toContainText('This is one-way');
  await confirm.getByRole('button', { name: 'Keep the design', exact: true }).click();
  await expect(page.locator('[data-canvas]')).toBeVisible();
  await page.getByRole('button', { name: 'Edit as HTML', exact: true }).click();
  await confirm.getByRole('button', { name: 'Switch to HTML', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'HTML', exact: true })).toHaveValue(
    /Start with the reason you are writing/,
  );
  await page.getByRole('button', { name: 'Save new version', exact: true }).click();
  await expect(page.getByText('Version 2 · autumn-news', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'HTML', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Use the visual editor', exact: true }).click();
  await page.getByRole('button', { name: 'Start designing', exact: true }).click();
  await expect(page.locator('[data-canvas]')).toContainText('Something new is here');
});

test('the editor fits a phone and opens the settings of the selected block', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await create(page, 'Newsletter');
  await page.getByRole('textbox', { name: 'Button text', exact: true }).click();
  await page.getByRole('button', { name: 'Block settings', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Button settings', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

const footer = { id: 'foot', type: 'footer', company: '', address: 'Rue 1', unsubscribe: 'Leave' };
async function openDesign(page: Page, blocks: unknown[], preheader = '') {
  const response = await page.request.post('/api/templates', {
    headers: { Origin: webUrl },
    data: {
      name: 'Stored',
      identifier: 'stored',
      content: { subject: 'Hello', html: '<p>The stored email</p>' },
      design: {
        version: 1,
        preheader,
        style: {
          brand: '#4d507f',
          background: '#f1f0ec',
          surface: '#ffffff',
          text: '#25243a',
          font: 'arial',
          width: 600,
        },
        fallbacks: { first_name: 'there' },
        blocks: [...blocks, footer],
      },
    },
  });
  expect(response.ok()).toBe(true);
  await page.goto(`/templates/${(await response.json()).id}`);
}
const alert = (page: Page) => page.locator('[data-slot="banner-body"][data-tone="red"]');
const headingBlock = (text: string) => ({
  id: 'h',
  type: 'heading',
  text,
  level: 1,
  align: 'left',
});
const textBlock = (spans: unknown[]) => ({
  id: 't',
  type: 'text',
  align: 'left',
  content: [{ type: 'p', spans }],
});
const paste = (page: Page, name: string, type: string, value: string) =>
  page
    .locator('[data-canvas]')
    .getByRole('textbox', { name, exact: true })
    .evaluate(
      (element, [type, value]) => {
        (element as HTMLElement).focus();
        document.getSelection()!.selectAllChildren(element);
        const data = new DataTransfer();
        data.setData(type!, value!);
        element.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        );
      },
      [type, value],
    );

test('text over a limit is cut or refused with a reason, and undo still works', async ({
  page,
}) => {
  await openDesign(page, [headingBlock('Short'), textBlock([{ text: 'Body' }])], 'p'.repeat(290));
  const heading = page.getByRole('textbox', { name: 'Heading text', exact: true });
  const text = page.locator('[data-canvas]').getByRole('textbox', { name: 'Text', exact: true });
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const reason = alert(page);
  await expect(heading).toHaveText('Short');

  await paste(page, 'Heading text', 'text/plain', 'x'.repeat(3000));
  await expect(heading).toHaveText('x'.repeat(2000));
  await expect(reason).toHaveText('This text can have up to 2,000 characters.');
  await page.keyboard.type('more');
  await expect(heading).toHaveText('x'.repeat(2000));
  await page.getByRole('toolbar').getByRole('button', { name: 'Insert contact detail' }).click();
  await page.getByRole('menuitem', { name: 'First name', exact: true }).click();
  await expect(heading).toHaveText('x'.repeat(2000));
  await undo.click();
  await expect(heading).toHaveText('Short');
  await expect(reason).toHaveCount(0);

  await paste(page, 'Text', 'text/html', `<p><b>${'y'.repeat(21000)}</b></p>`);
  await expect(text).toHaveText('y'.repeat(20000));
  await expect(reason).toContainText('up to 20,000 characters');
  await undo.click();
  await paste(page, 'Text', 'text/html', '<p>line</p>'.repeat(501));
  await expect(reason).toContainText('too many lines');
  await expect(text).toHaveText('Body');

  await page.getByRole('radio', { name: 'Whole email', exact: true }).click();
  const line = settings(page).getByLabel('Preview line', { exact: true });
  await settings(page).getByRole('button', { name: 'Insert contact detail' }).click();
  await page.getByRole('menuitem', { name: 'First name', exact: true }).click();
  await expect(settings(page)).toContainText('at most 300 characters');
  await expect(line).toHaveValue('p'.repeat(290));
});

test('one block too many is refused and the email stays as it was', async ({ page }) => {
  await openDesign(
    page,
    Array.from({ length: 198 }, (_, index) => ({ id: `d${index}`, type: 'divider' })),
  );
  await add(page, 'divider');
  await expect(page.locator('[data-canvas] [data-block]')).toHaveCount(200);
  await add(page, 'divider');
  await expect(alert(page)).toHaveText('An email can have up to 200 blocks.');
  await expect(page.locator('[data-canvas] [data-block]')).toHaveCount(200);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('[data-canvas] [data-block]')).toHaveCount(199);
});

test('a stored design over a limit can be shortened or kept as HTML', async ({ page }) => {
  await openDesign(page, [headingBlock('x'.repeat(2500))]);
  await expect(alert(page)).toContainText('too long to open here');
  await page.getByRole('button', { name: 'Edit as HTML', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'HTML', exact: true })).toHaveValue(
    '<p>The stored email</p>',
  );
  await unsaved(page).getByRole('button', { name: 'Discard', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Discard changes', exact: true })
    .click();
  await page.getByRole('button', { name: 'Shorten it to fit', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Heading text', exact: true })).toHaveText(
    'x'.repeat(2000),
  );
  await page.getByRole('button', { name: 'Save new version', exact: true }).click();
  await expect(page.getByText('Version 2 · stored', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-canvas]')).toBeVisible();
});

test('looking into text without typing changes nothing, and typing in a bold link keeps the cursor', async ({
  page,
}) => {
  await openDesign(page, [
    textBlock([{ text: 'Read  our ' }, { text: 'news', bold: true, link: 'https://example.test' }]),
  ]);
  const text = page.locator('[data-canvas]').getByRole('textbox', { name: 'Text', exact: true });
  const whole = page.getByRole('radio', { name: 'Whole email', exact: true });
  await text.click();
  await expect(whole).not.toBeChecked();
  await whole.click();
  await expect(whole).toBeChecked();
  await expect(unsaved(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await text.locator('b').click();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('XYZ');
  await expect(text).toHaveText(/XYZ/);
  await expect(unsaved(page)).toBeVisible();
});

import { expect, test, type Page } from '@playwright/test';
import { fixtureUrl } from './origins';
import { inboxIds, inboxTeam } from './inboxes-fixture';
import { startInDeveloperView } from './workspace-view';

const support = '00000000-0000-4000-8000-000000000901';
const order = '00000000-0000-4000-8000-000000000911';
const invoice = '00000000-0000-4000-8000-000000000913';
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const row = (page: Page, thread: string) => page.locator(`[data-row="${thread}"]`);
const message = (page: Page) => page.getByRole('textbox', { name: 'Message' });
const notice = (page: Page) => page.getByRole('region', { name: 'Notifications' });
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);

const file = (name: string) => ({
  name,
  mimeType: 'text/plain',
  buffer: Buffer.from(`The content of ${name}`),
});
const picker = (page: Page) => page.getByLabel('Files to add');
const files = (page: Page) => page.getByRole('list', { name: 'Files' }).getByRole('listitem');

test.describe.configure({ mode: 'parallel' });
test.use({ actionTimeout: 10_000 });

type State = {
  sends: number;
  drafts: { id: string; text: string | null; attachments: { filename: string }[] }[];
  agent: {
    auto_send: boolean;
    include_read: boolean;
    instructions: string | null;
    actions: string[];
  };
  threads: {
    id: string;
    folder: string;
    labels: string[];
    assignee?: { email: string };
    emails: {
      to: string[];
      cc: string[];
      text: string;
      read: boolean;
      attachments: { filename: string }[];
    }[];
  }[];
};
const state = async (page: Page) =>
  (await (await page.request.get(`${fixtureUrl}/fixtures/inboxes`)).json()) as State;
const thread = async (page: Page, id: string) =>
  (await state(page)).threads.find((item) => item.id === id)!;

async function start(page: Page, data: { empty?: boolean; viewer?: boolean } = {}) {
  await page.request.post(`${fixtureUrl}/reset`);
  if (data.viewer)
    await page.request.post(`${fixtureUrl}/fixtures/platform`, { data: { viewer: true } });
  await page.request.post(`${fixtureUrl}/fixtures/inboxes`, { data });
  await page.route('**/api/team', (route) => route.fulfill({ json: inboxTeam }));
  await startInDeveloperView(page);
  await page.goto('/login');
  await page.getByLabel('Work email').fill('tester@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await button(page, 'Sign in').click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}

test('explains an empty workspace and creates an inbox that is forwarded', async ({ page }) => {
  await start(page, { empty: true });
  await page
    .getByRole('group', { name: 'Page groups' })
    .getByRole('button', { name: 'Email' })
    .click();
  await page.getByRole('link', { name: 'Inboxes' }).click();
  await page.getByRole('main').getByRole('button', { name: /inbox/i }).first().click();
  const dialog = page.getByRole('dialog');
  await button(page, 'Create inbox').click();
  await expect(dialog.getByText(/does not have receiving enabled/)).toBeVisible();
  await dialog.getByRole('checkbox', { name: /Keep the mail where it is/ }).click();
  await button(page, 'Create inbox').click();
  await expect(page).toHaveURL(/\/inboxes\/0000/);
  await expect(page.getByRole('heading', { name: 'Waiting for the first mail' })).toBeVisible();
  await expect(page.getByText('in-7f3a@inbound.flare.test')).toBeVisible();
});

test('shows which inbox needs somebody, and new mail without a reload', async ({ page }) => {
  await start(page);
  await page.goto('/inboxes');
  await expect(
    page.getByRole('table', { name: 'Inboxes' }).getByText('2 unread', { exact: true }),
  ).toBeVisible();
  await page
    .getByRole('table', { name: 'Inboxes' })
    .getByRole('link', { name: /Support/ })
    .click();
  await expect(row(page, order)).toContainText('Unread');
  await expect(row(page, invoice)).toContainText('Needs approval');
  await expect(row(page, invoice)).toContainText('Priya Raman');
  await expect(row(page, order)).toContainText('The two blue ones.');
  await page.request.post(`${fixtureUrl}/fixtures/inboxes`, { data: { arrive: 'Just came in' } });
  await expect(page.getByText('Just came in')).toBeVisible({ timeout: 12_000 });
});

test('keeps search, filters and the open conversation in the address', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}`);
  await page.getByRole('searchbox', { name: 'Search mail' }).fill('invoice');
  await expect(page.locator('[data-row]')).toHaveCount(1);
  await row(page, invoice).click();
  await expect(page.getByRole('heading', { name: 'Invoice for October' })).toBeVisible();
  expect(param(page, 'q')).toBe('invoice');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Invoice for October' })).toBeVisible();
  await expect(page.locator('[data-row]')).toHaveCount(1);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Invoice for October' })).toBeHidden();

  await page.getByRole('searchbox', { name: 'Search mail' }).fill('inv');
  await expect(page.locator('[data-row]')).toHaveCount(1);
  await expect(row(page, invoice)).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search mail' }).fill('zzz');
  await expect(page.getByText('Nothing found for “zzz”')).toBeVisible();
  await expect(page.getByText(/beginning of each word/)).toBeVisible();
  await button(page, 'Clear the search').click();
  await expect(page.locator('[data-row]')).toHaveCount(3);
  await button(page, 'Filter').click();
  await page.getByRole('checkbox', { name: 'Urgent' }).click();
  await expect(page.locator('[data-row]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await button(page, 'Remove filter Urgent').click();
  await expect(page.locator('[data-row]')).toHaveCount(3);
});

test('folds what was said before and marks the conversation as read', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}`);
  await row(page, order).click();
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation.getByText('The two blue ones.')).toBeVisible();
  await expect(conversation.getByText('On Monday Acme wrote:')).toBeHidden();
  await button(page, 'Show quoted text').click();
  await expect(conversation.getByText(/On Monday Acme wrote:/)).toBeVisible();
  await expect(conversation.locator('article > button[aria-expanded="false"]')).toHaveCount(2);
  await expect.poll(async () => (await thread(page, order)).emails.at(-1)!.read).toBe(true);
  await expect(row(page, order)).not.toContainText('Unread');
});

test('shows received HTML without its scripts, forms and remote images', async ({ page }) => {
  await start(page);
  const asked: string[] = [];
  await page.route('https://img.example/**', (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 204 });
  });
  await page.goto(`/inboxes/${support}`);
  await page.getByRole('link', { name: /Bean Weekly/ }).click();
  const frame = page.locator('iframe[title="Email: Fresh beans this week"]');
  await expect(frame).toHaveAttribute('sandbox', '');
  const source = (await frame.getAttribute('srcdoc'))!;
  expect(source).toContain('Fresh beans');
  expect(source).not.toMatch(/<script|onerror|<form|<input|href="https:\/\/shop/);
  await expect(page).not.toHaveTitle(/taken/);
  expect(asked).toEqual([]);
  await button(page, '1 link').click();
  await expect(page.getByText('https://shop.example/beans')).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page, 'Show 1 image').click();
  await expect.poll(() => asked.length).toBe(1);
});

test('keeps an answer while it is written and sends it once', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}?thread=${order}`);
  await button(page, 'Reply to all').click();
  await message(page).pressSequentially('Two new cups are on the way. j e r');
  await expect(page.getByText(/^Saved/).first()).toBeVisible();
  await page.reload();
  await expect(message(page)).toHaveText('Two new cups are on the way. j e r');
  await message(page).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Your draft, not sent' })).toBeVisible();
  await button(page, 'Continue writing').click();
  await expect(message(page)).toHaveText('Two new cups are on the way. j e r');
  await button(page, /^Send/).evaluate((element: HTMLButtonElement) => {
    element.click();
    element.click();
  });
  await expect(notice(page).getByText(/^Sent to/)).toBeVisible();
  const found = await state(page);
  expect(found.sends).toBe(1);
  const last = found.threads.find((item) => item.id === order)!.emails.at(-1)!;
  expect(last).toMatchObject({
    to: ['Ana Customer <ana@example.test>'],
    cc: ['Ben Stock <ben@example.test>'],
  });
  await expect(row(page, order)).toContainText('Ana Customer');
  expect(found.drafts).toHaveLength(1);
});

test('keeps the text when sending fails, and sends it with the same key', async ({ page }) => {
  await start(page);
  const keys: string[] = [];
  let refuse = true;
  await page.route('**/drafts/*/send', async (route) => {
    keys.push(route.request().headers()['idempotency-key'] ?? '');
    if (!refuse) return route.continue();
    refuse = false;
    return route.fulfill({
      status: 422,
      json: { statusCode: 422, name: 'suppressed', message: 'This address blocks your email.' },
    });
  });
  await page.goto(`/inboxes/${support}?thread=${order}&write=reply`);
  await message(page).pressSequentially('Hello');
  await button(page, /^Send/).click();
  await expect(page.getByText('This address blocks your email.')).toBeVisible();
  await expect(message(page)).toHaveText('Hello');
  await button(page, /^Send/).click();
  await expect(notice(page).getByText(/^Sent to/)).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
});

test('forwards an email', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}?thread=${order}`);
  await button(page, 'Forward').click();
  await page.getByRole('textbox', { name: 'To' }).fill('stock@example.test');
  await page.keyboard.press('Enter');
  await message(page).pressSequentially('Please check');
  await button(page, /^Send/).click();
  await expect(notice(page).getByText('Sent to stock@example.test')).toBeVisible();
  expect((await thread(page, order)).emails.at(-1)).toMatchObject({
    to: ['stock@example.test'],
    text: 'Please check',
  });
});

test('writes a new message that is still there after a reload', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}`);
  await button(page, /^New message/).click();
  await page.getByRole('textbox', { name: 'To' }).fill('new@example.test');
  await page.getByRole('textbox', { name: 'Subject' }).fill('Friday');
  await message(page).pressSequentially('Does Friday work for you?', { delay: 40 });
  await expect.poll(() => param(page, 'draft')).toBeTruthy();
  await expect(message(page)).toHaveText('Does Friday work for you?');
  await expect(page.getByText(/^Saved/).first()).toBeVisible();
  await page.reload();
  await expect(message(page)).toHaveText('Does Friday work for you?');
  await button(page, 'Discard the draft').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
  await expect(message(page)).toBeHidden();
  expect((await state(page)).drafts).toHaveLength(1);
});

test('lets a person read, edit and send what the assistant wrote', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}`);
  await page.getByRole('tab', { name: /To approve/ }).click();
  await expect(page.locator('[data-row]')).toHaveCount(1);
  await page.locator('[data-row]').click();
  const card = page.getByRole('region', { name: 'Answer waiting for approval' });
  await expect(card.getByText('The invoice is in your account now.')).toBeVisible();
  await expect(card.getByText(/with the API key “Answer robot”/)).toBeVisible();
  expect((await state(page)).sends).toBe(0);
  await card.getByRole('button', { name: 'Edit' }).click();
  await message(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Best, Tess');
  await button(page, /^Send/).click();
  await expect(notice(page).getByText(/^Sent to/)).toBeVisible();
  expect((await thread(page, invoice)).emails.at(-1)!.text).toBe(
    'The invoice is in your account now. Best, Tess',
  );
});

test('sends or discards an answer of the assistant as it is', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}?thread=${invoice}`);
  await button(page, 'Discard').click();
  await button(page, 'Keep it').click();
  await button(page, 'Send answer').click();
  await expect(notice(page).getByText(/^Sent to/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Answer waiting for approval' })).toBeHidden();
  expect((await state(page)).sends).toBe(1);
});

test('says what sending without approval means before it is on', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}`);
  await button(page, 'Assistant').click();
  const panel = page.getByRole('dialog', { name: 'Assistant' });
  await expect(panel.getByText(/Flare has no AI model of its own/)).toBeVisible();
  await expect(panel.getByRole('region', { name: 'Node code' })).toContainText(
    `/inboxes/${support}/agent`,
  );
  const alone = panel.getByRole('switch', { name: 'Send without approval' });
  await alone.click();
  const question = page.getByRole('alertdialog');
  await expect(question.getByText(/Nobody reads it first/)).toBeVisible();
  await question.getByRole('button', { name: 'Keep approval' }).click();
  await expect(alone).not.toBeChecked();
  expect((await state(page)).agent.auto_send).toBe(false);
  await alone.click();
  await question.getByRole('button', { name: 'Send without approval' }).click();
  await expect(alone).toBeChecked();
  await expect(panel.getByRole('checkbox', { name: /Forward/ })).toBeHidden();
  await expect(panel.getByRole('region', { name: 'Node code' })).toContainText(inboxIds.urgent);
  await expect(panel.getByRole('region', { name: 'Node code' })).toContainText(
    'claim.instructions',
  );
  await panel.getByRole('checkbox', { name: 'Archive' }).click();
  await panel.getByRole('checkbox', { name: /mail that somebody has read/ }).click();
  await panel.getByLabel('Instructions').fill('Never promise a refund.');
  await button(page, 'Save assistant').click();
  await expect(panel).toBeHidden();
  expect((await state(page)).agent).toMatchObject({
    auto_send: true,
    include_read: true,
    actions: ['draft_reply', 'archive'],
    instructions: 'Never promise a refund.',
  });
});

test('gives a conversation to somebody and takes it back', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}?thread=${order}`);
  await expect(page.getByRole('heading', { name: 'Order 48213 arrived broken' })).toBeVisible();
  await page.keyboard.press('i');
  const people = page.getByRole('menuitemradio');
  await expect(people).toHaveText([/Browser Tester \(you\)$/, /Tess Stock$/]);
  await page.keyboard.press('Enter');
  await expect(row(page, order)).toContainText('Assigned to Browser Tester');
  await expect(page.getByText('Assigned to you')).toBeVisible();
  expect((await thread(page, order)).assignee?.email).toBe('tester@example.test');
  await button(page, 'Filter').click();
  const mine = page.getByRole('combobox', { name: 'Assigned to' });
  await mine.click();
  await page.getByRole('option', { name: 'Browser Tester (you)' }).click();
  await expect(page.locator('[data-row]')).toHaveCount(1);
  expect(param(page, 'assignee')).toBe('tester@example.test');
  await mine.click();
  await page.getByRole('option', { name: 'Nobody' }).click();
  await expect(page.locator('[data-row]')).toHaveCount(2);
  await expect(row(page, order)).toBeHidden();
  await expect(page.locator('[data-slot="select-item"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(mine).toBeHidden();
  await button(page, 'Remove filter Assigned to nobody').click();
  await expect(page.locator('[data-row]')).toHaveCount(3);
  await button(page, 'Assigned to Browser Tester').click();
  await page.getByRole('menuitemradio', { name: 'Tess Stock' }).click();
  await expect(row(page, order)).toContainText('Assigned to Tess Stock');
  await button(page, 'Assigned to Tess Stock').click();
  await page.getByRole('menuitemradio', { name: 'Nobody' }).click();
  await expect(row(page, order)).not.toContainText('Assigned');
  expect((await thread(page, order)).assignee).toBeUndefined();
});

test('says when an answer bounced and links to it in the log', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}?thread=${order}`);
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  const answer = conversation.getByRole('article', { name: 'Email from Acme Support' });
  await expect(answer).toContainText('Bounced');
  await answer.getByRole('button').click();
  await expect(answer.getByText('This email bounced')).toBeVisible();
  await expect(answer.getByRole('link', { name: 'See what happened' })).toHaveAttribute(
    'href',
    '/emails/00000000-0000-4000-8000-000000000922',
  );
  await page.goto(`/inboxes/${support}?thread=${invoice}`);
  await button(page, 'Send answer').click();
  await expect(conversation.getByRole('link', { name: 'Delivered' })).toBeVisible();
});

test('adds, opens and removes the files of a draft one at a time', async ({ page }) => {
  await start(page);
  const replaced: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'PATCH' || !request.url().includes('/drafts/')) return;
    if ('attachments' in request.postDataJSON()) replaced.push(request.url());
  });
  await page.goto(`/inboxes/${support}?thread=${order}&write=reply`);
  await expect(message(page)).toBeVisible();
  await picker(page).setInputFiles([file('one.txt'), file('two.txt')]);
  await expect(button(page, 'Remove two.txt')).toBeVisible();
  const stored = async () =>
    (await state(page)).drafts[0]!.attachments.map(({ filename }) => filename);
  expect(await stored()).toEqual(['one.txt', 'two.txt']);
  await page.reload();
  await expect(files(page)).toHaveCount(2);
  await picker(page).setInputFiles(file('three.txt'));
  await expect(button(page, 'Remove three.txt')).toBeVisible();
  await button(page, 'Remove one.txt').click();
  await expect.poll(stored).toEqual(['two.txt', 'three.txt']);
  await picker(page).setInputFiles(file('refused.bin'));
  await expect(page.getByText('refused.bin was not added')).toBeVisible();
  await expect(files(page)).toHaveCount(2);
  const opened = page.waitForRequest('https://files.example.test/**');
  await page.route('https://files.example.test/**', (route) =>
    route.fulfill({ headers: { 'content-disposition': 'attachment' }, body: 'two' }),
  );
  await button(page, 'Download two.txt').click();
  expect((await opened).url()).toContain('two.txt');
  await message(page).pressSequentially('Here they are');
  await button(page, /^Send/).click();
  await expect(notice(page).getByText(/^Sent to/)).toBeVisible();
  expect((await thread(page, order)).emails.at(-1)!.attachments).toHaveLength(2);
  expect(replaced).toEqual([]);
});

test('starts a new message with a file and forwards one with a file', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}?write=new`);
  await expect(message(page)).toBeVisible();
  await picker(page).setInputFiles(file('plan.txt'));
  await expect.poll(() => param(page, 'draft')).toBeTruthy();
  await expect(button(page, 'Download plan.txt')).toBeVisible();
  await button(page, 'Remove plan.txt').click();
  await expect.poll(async () => (await state(page)).drafts[0]!.attachments).toEqual([]);
  await page.goto(`/inboxes/${support}?thread=${order}&write=forward`);
  await picker(page).setInputFiles(file('note.txt'));
  await expect(button(page, 'Remove note.txt')).toBeVisible();
  await page.getByRole('textbox', { name: 'To' }).fill('stock@example.test');
  await page.keyboard.press('Enter');
  await button(page, /^Send/).click();
  await expect(notice(page).getByText('Sent to stock@example.test')).toBeVisible();
  expect((await thread(page, order)).emails.at(-1)!.attachments).toMatchObject([
    { filename: 'note.txt' },
  ]);
});

test('works from the keyboard and never while somebody types', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}`);
  await expect(row(page, order)).toBeVisible();
  await page.keyboard.press('j');
  await expect(row(page, order)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Order 48213 arrived broken' })).toBeVisible();
  await page.keyboard.press('j');
  await expect(page.getByRole('heading', { name: 'Fresh beans this week' })).toBeVisible();
  await page.keyboard.press('k');
  await expect(page.getByRole('heading', { name: 'Order 48213 arrived broken' })).toBeVisible();
  await page.keyboard.press('l');
  await page.getByRole('menuitemcheckbox', { name: 'Urgent' }).click();
  await expect.poll(async () => (await thread(page, order)).labels.length).toBe(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await page.keyboard.press('u');
  await expect(row(page, order)).toContainText('Unread');
  expect(param(page, 'thread')).toBeNull();

  await page.goto(`/inboxes/${support}?thread=${order}`);
  await expect(page.getByRole('heading', { name: 'Order 48213 arrived broken' })).toBeVisible();
  await page.keyboard.press('e');
  await expect(notice(page).getByText('Archived')).toBeVisible();
  await expect(row(page, order)).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Fresh beans this week' })).toBeVisible();
  await button(page, 'Undo').click();
  await expect(row(page, order)).toBeVisible();
  await expect.poll(async () => (await thread(page, order)).folder).toBe('inbox');

  await page.keyboard.press('Escape');
  await page.keyboard.press('/');
  await page.keyboard.type('juen?');
  await expect(page.getByRole('searchbox', { name: 'Search mail' })).toHaveValue('juen?');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('searchbox', { name: 'Search mail' }).fill('');
  await row(page, order).focus();
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
});

test('undo puts a conversation back where it was', async ({ page }) => {
  await start(page);
  await page.goto(`/inboxes/${support}?thread=${invoice}`);
  await button(page, 'Archive').click();
  await expect.poll(async () => (await thread(page, invoice)).folder).toBe('archive');
  await page.goto(`/inboxes/${support}?q=invoice&thread=${invoice}`);
  await button(page, 'Move to the trash').click();
  await expect.poll(async () => (await thread(page, invoice)).folder).toBe('trash');
  await button(page, 'Undo').click();
  await expect.poll(async () => (await thread(page, invoice)).folder).toBe('archive');
});

test('goes from the list to the conversation to the answer on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page);
  await page.goto(`/inboxes/${support}`);
  await row(page, order).click();
  await expect(row(page, order)).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Order 48213 arrived broken' })).toBeVisible();
  await button(page, 'Reply').click();
  await expect(page.getByRole('heading', { name: 'Order 48213 arrived broken' })).toBeHidden();
  const box = (await page.getByRole('region', { name: 'Answer' }).boundingBox())!;
  expect(box.width).toBeGreaterThan(350);
  await button(page, 'Conversation').click();
  await expect(page.getByRole('heading', { name: 'Order 48213 arrived broken' })).toBeVisible();
  await button(page, 'Back').click();
  await expect(row(page, order)).toBeVisible();
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(sideways).toBeLessThanOrEqual(0);
});

test('lets a viewer read and nothing else', async ({ page }) => {
  await start(page, { viewer: true });
  await page.goto(`/inboxes/${support}?thread=${invoice}`);
  await expect(page.getByRole('article').getByText('We did not get the invoice.')).toBeVisible();
  await expect(page.getByText('The invoice is in your account now.')).toBeVisible();
  for (const name of [/^Reply/, /^New message/, 'Send answer', 'Archive', 'Label', 'Assign'])
    await expect(button(page, name)).toBeHidden();
  await page.keyboard.press('r');
  await page.keyboard.press('e');
  await expect(message(page)).toBeHidden();
  expect((await thread(page, invoice)).folder).toBe('inbox');
});

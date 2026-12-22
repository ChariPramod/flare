import { expect, it } from 'vitest';
import type { Connection } from '../lib/connections';
import { stillUsedBy } from './audience-usage';
import { mentions } from './automations/automation-list';
import type { Definition } from './automations/sequence';
import { initialDraft, type Campaign, type Content } from './campaign-model';
import { templateContent } from './campaign-template';
import type { Picture } from './email-builder/image-upload';
import { imageTag } from './image-detail';
import { templateCall } from './template-code';
import type { VariableList } from './template-model';

const link = (kind: string, extra: Partial<Connection>) =>
  ({ kind, id: null, status: null, count: null, ...extra }) as Connection;

it('warns before a delete about what still needs the object, not about history', () => {
  const draft = link('broadcast', { id: 'c1', status: 'draft' });
  const automation = link('automation', { id: 'a1', status: 'enabled' });
  const many = link('template', { count: 4 });
  const used = [
    draft,
    automation,
    many,
    link('broadcast', { id: 'c2', status: 'sent' }),
    link('broadcast', { id: 'c3', status: 'canceled' }),
    link('contact', { count: 80 }),
  ];
  expect(stillUsedBy(used)).toEqual([draft, automation, many]);
});

it('finds the automations that use a template or a list', () => {
  const definition = {
    trigger: 'order_paid',
    steps: [
      { id: 'one', type: 'send_email', template_id: 't1' },
      { id: 'two', type: 'add_to_list', list_id: 'l1' },
    ],
  } as unknown as Definition;
  expect(mentions(definition, ['t1', 'l1'])).toBe(true);
  expect(mentions(definition, ['t1', 'l2'])).toBe(false);
  expect(mentions(definition, [])).toBe(true);
});

it('begins a campaign with the people or the template it was started from', () => {
  expect(initialDraft(false, undefined, { list_id: 'l1', topic_id: 't1' })).toMatchObject({
    audience: 'list',
    list_id: 'l1',
    topic_id: 't1',
    mode: 'compose',
  });
  expect(initialDraft(false, undefined, { segment_id: 's1' }).audience).toBe('segment');
  expect(initialDraft(false, undefined, { template_id: 't1', template_version: 3 })).toMatchObject({
    audience: 'all',
    mode: 'template',
    template_id: 't1',
    template_version: 3,
  });
});

it('saves the version that won as the template', () => {
  const saved = {
    subject: 'Saved',
    html: '<p>saved</p>',
    text_body: 'saved',
    variables: { first_name: 'there' },
    design: { blocks: [] },
  } as unknown as Content;
  const variants = [{ subject: 'A' }, { subject: 'B', html: '<p>b</p>', text: 'b' }];
  const campaign = { variants, winner: 1 } as unknown as Campaign;
  expect(templateContent(campaign, saved)).toEqual({
    content: { subject: 'B', html: '<p>b</p>', text: 'b', variables: { first_name: 'there' } },
    design: undefined,
  });
  expect(templateContent({ ...campaign, winner: 0 }, saved)).toMatchObject({
    content: { subject: 'A', html: '<p>saved</p>' },
    design: saved.design,
  });
});

it('asks only for the values a template needs, and not for those Flare fills in', () => {
  const list = {
    data: [
      { key: 'order', required: true, provided: false },
      { key: 'FLARE_UNSUBSCRIBE_URL', required: false, provided: true },
    ],
    example: { order: '1042', FLARE_UNSUBSCRIBE_URL: 'x' },
  } as unknown as VariableList;
  expect(templateCall({ id: 't1', alias: 'receipt', from: null }, list, 'a@b.test').body).toEqual({
    from: 'a@b.test',
    to: 'ada@example.com',
    template: { id: 'receipt', variables: { order: '1042' } },
  });
  const plain = templateCall(
    { id: 't1', alias: null, from: 'news@b.test' },
    { data: [], example: {} },
    'a@b.test',
  );
  expect(plain.body).toMatchObject({ from: 'news@b.test', template: { id: 't1' } });
});

it('writes an HTML tag that is safe to paste', () => {
  const picture = {
    name: 'spring-"sale"_2026.png',
    url: 'https://flare.test/i/abc',
    width: 1200,
    height: 480,
  } as Picture;
  expect(imageTag(picture)).toContain('alt="spring &quot;sale&quot; 2026" width="1200"');
});

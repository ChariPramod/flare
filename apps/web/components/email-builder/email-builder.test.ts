import { describe, expect, it } from 'vitest';
import {
  afterBlock,
  allBlocks,
  createBlock,
  duplicateBlock,
  insertBlock,
  locate,
  moveBlock,
  nudgeBlock,
  parseDesign,
  removeBlock,
  switchColumn,
  type Block,
  type Design,
} from './design';
import { cut, cutRich, limitProblem, shortenDesign } from './limits';
import { changeSubject, renderSaved, startFrom } from './prepare';
import { emptyHistory, record, redo, undo } from './history';
import {
  contrast,
  designIssues,
  fillFields,
  readableOn,
  renderDesign,
  renderHtml,
  renderPlainText,
  safeImage,
  safeLink,
} from './render';
import { starters } from './starters';

const design = (...blocks: Block[]): Design => ({ ...starters.at(-1)!.create(), blocks });
const heading = (id: string, text = id): Block => ({
  id,
  type: 'heading',
  text,
  level: 1,
  align: 'left',
});
const footer: Block = {
  id: 'footer',
  type: 'footer',
  company: 'Pareto & Co',
  address: '1 Rue du Port\nAbidjan',
  unsubscribe: 'Leave this list',
};
const everything = design(
  heading('h', 'Hello {{first_name}}'),
  {
    id: 't',
    type: 'text',
    align: 'left',
    content: [
      {
        type: 'p',
        spans: [
          { text: 'Plain ' },
          { text: 'bold', bold: true },
          { text: ' and ' },
          { text: 'both', bold: true, italic: true },
          { text: ' with a ' },
          { text: 'link', link: 'pareto.ci/news?for={{email}}&x=1' },
        ],
      },
      { type: 'ul', items: [[{ text: 'one' }], [{ text: 'two' }]] },
      { type: 'ol', items: [[{ text: 'first' }]] },
    ],
  },
  {
    id: 'i',
    type: 'image',
    src: 'https://img.example.com/a.png?a=1&b=2',
    alt: 'A "red" boat',
    link: 'https://pareto.ci',
    width: 50,
    align: 'center',
  },
  {
    id: 'b',
    type: 'button',
    label: 'Open {{company}}',
    link: 'https://pareto.ci/go',
    align: 'left',
    full: false,
  },
  { id: 'd', type: 'divider' },
  { id: 's', type: 'spacer', height: 40 },
  {
    id: 'c',
    type: 'columns',
    columns: [[heading('left', 'Left side') as never], [heading('right', 'Right side') as never]],
  },
  footer,
);

describe('rendered HTML', () => {
  const html = renderHtml(everything);
  it('contains every block', () => {
    expect(html).toContain('>Hello {{first_name}}</h1>');
    expect(html).toMatch(/<strong>bold<\/strong>/);
    expect(html).toMatch(/<strong><em>both<\/em><\/strong>/);
    expect(html).toContain('href="https://pareto.ci/news?for={{email}}&amp;x=1"');
    expect(html).toMatch(/<ul[^>]*><li[^>]*>one<\/li><li[^>]*>two<\/li><\/ul>/);
    expect(html).toMatch(/<ol[^>]*><li[^>]*>first<\/li><\/ol>/);
    expect(html).toContain('src="https://img.example.com/a.png?a=1&amp;b=2"');
    expect(html).toContain('alt="A &quot;red&quot; boat" width="268"');
    expect(html).toMatch(/<a href="https:\/\/pareto.ci\/go"[^>]*>Open \{\{company\}\}<\/a>/);
    expect(html).toContain('mso-padding-alt:14px 28px');
    expect(html).toContain('border-top:1px solid');
    expect(html).toContain('height:40px');
    expect(html).toContain('>Left side</h1>');
    expect(html).toContain('>Right side</h1>');
    expect(html).toContain('Pareto &amp; Co');
    expect(html).toContain('1 Rue du Port<br>Abidjan');
  });
  it('keeps the exact unsubscribe link the engines look for', () => {
    expect(html).toContain('<a href="{{{FLARE_UNSUBSCRIBE_URL}}}"');
    expect(html).toContain('>Leave this list</a>');
  });
  it('uses table layout, balanced Outlook comments and a mobile rule', () => {
    expect(html.match(/<!--\[if mso\]>/g)).toHaveLength(html.match(/<!\[endif\]-->/g)!.length);
    expect(html.match(/<table/g)).toHaveLength(html.match(/<\/table>/g)!.length);
    expect(html).toContain('@media only screen and (max-width: 599px)');
    expect(html).toContain('role="presentation"');
  });
  it('escapes everything typed and never emits a script or an unsafe address', () => {
    const attack = '"><script>alert(1)</script>\'';
    const hostile = design(
      heading('h', attack),
      {
        id: 't',
        type: 'text',
        align: 'left',
        content: [{ type: 'p', spans: [{ text: attack, link: 'javascript:alert(1)' }] }],
      },
      {
        id: 'i',
        type: 'image',
        src: `https://x.example/${attack}`,
        alt: attack,
        link: 'data:text/html,x',
        width: 100,
        align: 'left',
      },
      { id: 'b', type: 'button', label: attack, link: 'vbscript:x', align: 'left', full: true },
      { ...footer, company: attack, address: attack, unsubscribe: attack } as Block,
    );
    hostile.preheader = attack;
    const output = renderHtml(hostile);
    expect(output).not.toMatch(/<script|javascript:|vbscript:|data:text|"><script/i);
    expect(output.match(/&lt;script&gt;/g)!.length).toBeGreaterThanOrEqual(7);
  });
  it('hides the preheader and leaves it out when empty', () => {
    const base = design(heading('h'));
    expect(renderHtml(base)).not.toContain('mso-hide');
    expect(renderHtml({ ...base, preheader: 'Read {{first_name}}' })).toMatch(
      /display:none[^>]*>Read \{\{first_name\}\}&#847;/,
    );
  });
  it('leaves out blocks that have nothing to show', () => {
    const html = renderHtml(design({ ...createBlock('image'), id: 'i' }, heading('h', '  ')));
    expect(html).not.toMatch(/<img|<h1/);
  });
});

describe('template variables', () => {
  const accepted =
    /^(\{\{\{FLARE_UNSUBSCRIBE_URL\}\}\}|\{\{(?!constructor\}|prototype\})[a-zA-Z]\w*(\.[a-zA-Z]\w*)*\}\})$/;
  const typed =
    'a {{ {{ first_name }} }} {% if %} {# x #} {{{ raw }}} {{bad name}} {{constructor}} }}{';
  it.each([
    ['literal braces', design(heading('h', typed), footer)],
    ['every block', everything],
    ...starters.map((starter) => [starter.name, starter.create()] as [string, Design]),
  ])('pass the server checks for %s', (_name, value) => {
    const rendered = renderDesign(value, 'Hi {{first_name}}');
    for (const name of Object.keys(rendered.variables)) expect(name).toMatch(/^[a-zA-Z]\w{0,63}$/);
    for (const source of [rendered.html, rendered.text]) {
      expect(source.length).toBeGreaterThan(0);
      expect(source.length).toBeLessThanOrEqual(500000);
      for (const [token] of source.matchAll(/\{{2,3}[^{}]*\}{2,3}/g))
        expect(token).toMatch(accepted);
      expect(source).not.toMatch(/\{%|\{#/);
      expect(source.replace(/\{\{\{?[A-Za-z_.]+\}?\}\}/g, '')).not.toMatch(/[{}]{2}/);
    }
  });
  it('replaces fields next to literal braces and shows the braces to the reader', () => {
    const value = design(heading('h', '{{{first_name}}}'), footer);
    const { html, text } = renderDesign(value);
    const values = { first_name: 'Ada', FLARE_UNSUBSCRIBE_URL: 'https://x.example/u' };
    expect(fillFields(html, values, true)).toContain('&#123;Ada&#125;');
    expect(fillFields(text, values, false)).toContain('{ Ada }');
  });
  it('sends only the fallbacks in use, including the ones in the subject', () => {
    const value = {
      ...design(heading('h', '{{company}}')),
      fallbacks: { company: 'your team', first_name: 'there', plan: 'free', last_name: '' },
    };
    expect(renderDesign(value, 'Hi {{first_name}} {{last_name}}').variables).toEqual({
      company: 'your team',
      first_name: 'there',
    });
  });
  it('fills a preview the way the server does', () => {
    const { html } = renderDesign(everything);
    const values = {
      first_name: '<Ada>',
      email: 'a@x.example',
      company: 'Pareto',
      FLARE_UNSUBSCRIBE_URL: 'https://x.example/u',
    };
    const filled = fillFields(html, values, true);
    expect(filled).toContain('>Hello &lt;Ada&gt;</h1>');
    expect(filled).toContain('href="https://pareto.ci/news?for=a@x.example&amp;x=1"');
    expect(filled).toContain('>Open Pareto</a>');
    expect(filled).toContain('<a href="https://x.example/u"');
    expect(filled).not.toMatch(/[{}]{2}/);
  });
});

it('writes a readable plain-text version', () => {
  expect(renderPlainText(everything)).toBe(
    [
      'Hello {{first_name}}',
      'Plain bold and both with a link (https://pareto.ci/news?for={{email}}&x=1)',
      '- one\n- two',
      '1. first',
      'A "red" boat: https://pareto.ci',
      'Open {{company}}: https://pareto.ci/go',
      '----------',
      'Left side',
      'Right side',
      'Pareto & Co\n1 Rue du Port\nAbidjan\nLeave this list: {{FLARE_UNSUBSCRIBE_URL}}',
    ].join('\n\n'),
  );
});

it('accepts web, mail and phone addresses only', () => {
  expect(safeLink(' pareto.ci/a b ')).toBe('https://pareto.ci/a%20b');
  expect(safeLink('hello@pareto.ci')).toBe('mailto:hello@pareto.ci');
  expect(safeLink('tel:+225070000')).toBe('tel:+225070000');
  expect(safeLink('{{FLARE_UNSUBSCRIBE_URL}}')).toBe('{{{FLARE_UNSUBSCRIBE_URL}}}');
  for (const bad of ['', '#', 'javascript:alert(1)', 'java\nscript:x', '{{website}}', 'hello'])
    expect(safeLink(bad)).toBe('');
  expect(safeImage('mailto:a@b.co')).toBe('');
});

it('keeps text readable on the chosen colours', () => {
  expect(readableOn('#ffe066')).toBe('#1a1a1f');
  expect(readableOn('#4d507f')).toBe('#ffffff');
  expect(contrast('#ffffff', '#000000')).toBeCloseTo(21);
});

describe('design model', () => {
  it('opens a saved design unchanged and rejects one it does not know', () => {
    expect(parseDesign(JSON.parse(JSON.stringify(everything)))).toEqual(everything);
    expect(parseDesign({ ...everything, version: 2 })).toBeNull();
    expect(parseDesign({ ...everything, blocks: [{ id: 'x', type: 'video' }] })).toBeNull();
    expect(parseDesign(design(heading('same'), heading('same')))).toBeNull();
    expect(
      parseDesign({ ...everything, style: { ...everything.style, brand: 'red;x' } }),
    ).toBeNull();
  });
  it('adds a block after the selected one and keeps the footer last', () => {
    const value = design(heading('a'), heading('b'), footer);
    expect(afterBlock(value, 'text', 'a')).toMatchObject({ index: 1 });
    expect(afterBlock(value, 'text', null)).toMatchObject({ index: 2 });
    expect(afterBlock(value, 'text', 'footer')).toMatchObject({ index: 2 });
    expect(afterBlock(everything, 'text', 'left')).toEqual({ parent: 'c', side: 0, index: 1 });
    expect(afterBlock(everything, 'columns', 'left')).toEqual({ parent: null, index: 7 });
    expect(insertBlock(value, { ...footer, id: 'other' }, { parent: null, index: 0 })).toBe(value);
  });
  it('moves blocks within a list, out of a column and between columns', () => {
    const ids = (value: Design) => value.blocks.map((block) => block.id).join('');
    const value = design(heading('a'), heading('b'), heading('c'));
    expect(ids(moveBlock(value, 'a', { parent: null, index: 3 }))).toBe('bca');
    expect(ids(moveBlock(value, 'c', { parent: null, index: 0 }))).toBe('cab');
    expect(moveBlock(value, 'b', { parent: null, index: 2 })).toBe(value);
    expect(ids(nudgeBlock(value, 'a', 1))).toBe('bac');
    expect(nudgeBlock(value, 'a', -1)).toBe(value);
    expect(locate(nudgeBlock(everything, 'left', -1), 'left')).toEqual({ parent: null, index: 6 });
    expect(locate(nudgeBlock(everything, 'left', 1), 'left')).toEqual({ parent: null, index: 7 });
    expect(locate(switchColumn(everything, 'left', 1), 'left')).toMatchObject({ side: 1 });
    expect(moveBlock(everything, 'c', { parent: 'c', side: 0, index: 0 })).toBe(everything);
  });
  it('copies columns with new ids and deletes blocks', () => {
    const copy = duplicateBlock(everything, 'c')!;
    const ids = allBlocks(copy.design).map((block) => block.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(locate(copy.design, copy.id)).toEqual({ parent: null, index: 7 });
    expect(duplicateBlock(everything, 'footer')).toBeNull();
    expect(locate(removeBlock(everything, 'right'), 'right')).toBeNull();
  });
  it('lists what is still missing', () => {
    const messages = designIssues(
      design(createBlock('image'), createBlock('button'), { ...footer, address: '' } as Block),
    ).map((issue) => issue.message);
    expect(messages.join(' ')).toMatch(/image needs.*needs a link.*postal address/);
    expect(designIssues(design(heading('a')))[0]!.message).toContain('Add a footer');
    expect(designIssues(everything)).toEqual([]);
    expect(designIssues(everything, '', ['first_name', 'email'])).toEqual([
      { id: null, message: expect.stringContaining('“company” is not one of') },
    ]);
  });
});

it('undoes and redoes, joining quick typing into one step', () => {
  let history = emptyHistory<string>();
  history = record(history, 'a', 'text', 0);
  history = record(history, 'ab', 'text', 200);
  history = record(history, 'abc', '', 300);
  const back = undo(history, 'abcd')!;
  expect(back.value).toBe('abc');
  const first = undo(back.history, back.value)!;
  expect(first.value).toBe('a');
  expect(undo(first.history, first.value)).toBeNull();
  const again = redo(first.history, first.value)!;
  expect(again.value).toBe('abc');
  expect(redo(again.history, again.value)!.value).toBe('abcd');
  expect(record(again.history, 'x', '', 0).future).toEqual([]);
});

describe('size limits', () => {
  const long = (blocks: Block[], preheader = '') => ({ ...design(...blocks), preheader });
  const many = (amount: number) =>
    Array.from({ length: amount }, (_, index): Block => ({ id: `d${index}`, type: 'divider' }));
  const rich = (text: string): Block => ({
    id: 't',
    type: 'text',
    align: 'left',
    content: [{ type: 'p', spans: [{ text }] }],
  });
  it.each([
    ['heading', long([heading('h', 'x'.repeat(2001))]), 'up to 2,000 characters'],
    ['preview line', long([], 'x'.repeat(301)), 'preview line can have up to 300 characters'],
    ['text', long([rich('x'.repeat(20001))]), 'text block can have up to 20,000 characters'],
    ['blocks', long([...many(200), footer]), 'email can have up to 200 blocks'],
    [
      'column',
      long([{ id: 'c', type: 'columns', columns: [many(51) as never, []] }]),
      'column can have up to 50 blocks',
    ],
  ])('explains and shortens a design over the %s limit', (_name, value, message) => {
    expect(parseDesign(value)).toBeNull();
    expect(limitProblem(value)).toContain(message);
    expect(() => renderSaved(value, '')).toThrow(message);
    const shorter = shortenDesign(value)!;
    expect(parseDesign(shorter)).toEqual(shorter);
  });
  it('keeps the footer when there are too many blocks', () => {
    const shorter = shortenDesign(long([...many(230), footer]))!;
    expect(shorter.blocks).toHaveLength(200);
    expect(shorter.blocks.at(-1)).toEqual(footer);
  });
  it('does not call an unknown design too long', () => {
    expect(limitProblem(everything)).toBeNull();
    const unknown = { ...long([heading('h', 'x'.repeat(2001))]), version: 2 };
    expect(limitProblem(unknown)).toBeNull();
    expect(shortenDesign(unknown)).toBeNull();
  });
  it('never cuts a contact detail or an emoji in half', () => {
    expect(cut('Hi {{first_name}}!', 10)).toBe('Hi ');
    expect(cut('Hi {{first_name}}!', 17)).toBe('Hi {{first_name}}');
    expect(cut('ab\u{1F600}', 3)).toBe('ab');
    expect(cut('short', 5)).toBe('short');
  });
  it('cuts pasted text across styles and leaves out an endless link', () => {
    expect(
      cutRich(
        [
          { type: 'p', spans: [{ text: 'abc', bold: true, link: 'x'.repeat(2001) }] },
          { type: 'ul', items: [[{ text: 'def' }], [{ text: 'ghi' }]] },
        ],
        5,
      ),
    ).toEqual([
      { type: 'p', spans: [{ text: 'abc', bold: true }] },
      { type: 'ul', items: [[{ text: 'de' }]] },
    ]);
  });
});

describe('a campaign subject', () => {
  it('brings its fallbacks along when it changes', () => {
    const { design: blank } = startFrom('blank');
    expect(changeSubject(blank, 'Hi {{first_name}}, news')).toEqual({
      subject: 'Hi {{first_name}}, news',
      variables: { first_name: 'there' },
    });
    expect(changeSubject(blank, 'News')).toEqual({ subject: 'News', variables: {} });
    expect(changeSubject({ version: 2 }, 'News')).toEqual({ subject: 'News' });
  });
  it('is kept when a design starts from it', () => {
    expect(startFrom('blank', 'Hi {{first_name}}')).toMatchObject({
      subject: 'Hi {{first_name}}',
      variables: { first_name: 'there' },
    });
    expect(startFrom('blank').subject).toBe('Your subject');
  });
});

it('reads a contact detail in an address whatever its spacing', () => {
  for (const spaced of ['{{email}}', '{{ email }}', '{{  email}}'])
    expect(safeLink(`https://pareto.ci/a b?e=${spaced}&x=1`)).toBe(
      'https://pareto.ci/a%20b?e={{email}}&x=1',
    );
  expect(safeLink('{{{ FLARE_UNSUBSCRIBE_URL }}}')).toBe('{{{FLARE_UNSUBSCRIBE_URL}}}');
  for (const bad of ['{{ website }}', 'javascript:{{ email }}', '{{ email }}javascript:x'])
    expect(safeLink(bad)).toBe('');
  const { html, text } = renderDesign(
    design({
      id: 'b',
      type: 'button',
      label: 'Open',
      link: 'https://pareto.ci/?e={{ email }}',
      align: 'left',
      full: false,
    }),
  );
  const values = { email: 'a@x.example' };
  expect(fillFields(html, values, true)).toContain('href="https://pareto.ci/?e=a@x.example"');
  expect(fillFields(text, values, false)).toBe('Open: https://pareto.ci/?e=a@x.example');
});

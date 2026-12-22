import { describe, expect, it } from 'vitest';
import type { RichNode } from '../email-builder/design';
import {
  deliveryOf,
  isBlank,
  linkParts,
  mailTime,
  plural,
  richToMail,
  richToText,
  splitQuote,
  textToRich,
} from './words';

describe('the words of an email', () => {
  it('separates what was written from what was quoted', () => {
    expect(splitQuote('Yes\r\n\r\nOn Monday Ana wrote:\r\n> Hi', 'Yes')).toEqual({
      own: 'Yes',
      rest: 'On Monday Ana wrote:\n> Hi',
    });
    expect(splitQuote('Hello', null)).toEqual({ own: 'Hello', rest: '' });
    expect(splitQuote('Above the answer\nYes', 'Yes')).toEqual({
      own: 'Yes',
      rest: 'Above the answer\nYes',
    });
    expect(splitQuote(null, null)).toEqual({ own: '', rest: '' });
  });

  it('links web addresses only, without the full stop after them', () => {
    expect(linkParts('See https://a.test/x. (http://b.test) javascript:alert(1)')).toEqual([
      { text: 'See ' },
      { text: 'https://a.test/x', href: 'https://a.test/x' },
      { text: '. (' },
      { text: 'http://b.test', href: 'http://b.test' },
      { text: ') javascript:alert(1)' },
    ]);
  });

  it('writes the same answer as text and as HTML', () => {
    const nodes: RichNode[] = [
      { type: 'p', spans: [{ text: 'Hi <b>' }, { text: 'you', bold: true }] },
      { type: 'ol', items: [[{ text: 'one' }], [{ text: 'two' }]] },
      { type: 'p', spans: [{ text: 'shop', link: 'https://a.test' }] },
    ];
    expect(richToText(nodes)).toBe('Hi <b>you\n\n1. one\n2. two\n\nshop (https://a.test)');
    const html = richToMail(nodes);
    expect(html).toContain('Hi &lt;b&gt;<strong>you</strong>');
    expect(html).toContain('<ol><li>one</li><li>two</li></ol>');
    expect(html).toContain('<a href="https://a.test">shop</a>');
  });

  it('never writes a link that runs a script', () => {
    const html = richToMail([{ type: 'p', spans: [{ text: 'x', link: 'javascript:alert(1)' }] }]);
    expect(html).toBe('<p>x</p>');
  });

  it('turns text into paragraphs and knows when nothing is written', () => {
    expect(textToRich('One\nline\n\nTwo')).toHaveLength(2);
    expect(isBlank(textToRich('  \n '))).toBe(true);
    expect(isBlank(textToRich('x'))).toBe(false);
  });

  it('shows the hour today, the day this year and the year before that', () => {
    const now = new Date(2026, 11, 22, 12);
    expect(mailTime(new Date(2026, 11, 22, 9, 5).toISOString(), now)).toBe('09:05');
    expect(mailTime(new Date(2026, 10, 2).toISOString(), now)).not.toContain('2026');
    expect(mailTime(new Date(2024, 10, 2).toISOString(), now)).toContain('2024');
  });

  it('counts', () => {
    expect(plural(1, 'file')).toBe('1 file');
    expect(plural(1200, 'file')).toBe(`${(1200).toLocaleString()} files`);
  });
});

describe('what happened to a sent email', () => {
  it('stays quiet when all is well and speaks up when it is not', () => {
    expect(deliveryOf('delivered')).toEqual({ tone: 'quiet', title: 'Delivered' });
    expect(deliveryOf('sent')).toEqual({ tone: 'quiet', title: 'On its way' });
    for (const event of ['bounced', 'complained', 'failed', 'suppressed', 'canceled'])
      expect(deliveryOf(event)).toMatchObject({ tone: 'red', detail: expect.any(String) });
  });
});

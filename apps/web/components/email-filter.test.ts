import { describe, expect, it } from 'vitest';
import {
  emailPlace,
  problems,
  readEmailFilter,
  readStatus,
  readTags,
  tagHref,
  tagText,
} from './email-filter';

const read = (text: string) => readEmailFilter(new URLSearchParams(text)).filter;

describe('the filters in the address of the emails page', () => {
  it('sends every filter another page links with', () => {
    expect(
      read(
        'q=receipt&status=sent&reached=delivered&tag=category:receipt&provider=gmail.com&domain_id=d1&api_key_id=k1&template_id=t1&broadcast_id=b1&automation_id=a1&contact_id=c1',
      ),
    ).toEqual({
      q: 'receipt',
      status: 'sent',
      reached: 'delivered',
      tag: 'category:receipt',
      provider: 'gmail.com',
      domain_id: 'd1',
      api_key_id: 'k1',
      template_id: 't1',
      broadcast_id: 'b1',
      automation_id: 'a1',
      contact_id: 'c1',
    });
  });
  it('turns days into times and drops what it does not know', () => {
    const filter = read('from=2026-12-01&to=2026-12-02&status=nonsense&reached=nowhere&other=1');
    expect(Object.keys(filter)).toEqual(['created_after', 'created_before']);
    expect(new Date(filter.created_after!).getDate()).toBe(1);
  });
  it('reads an address in to as the recipient, not as a day', () => {
    expect(read('to=ama%40example.com')).toEqual({ to: 'ama@example.com' });
  });
  it('reads an address in from as the sender, not as a day', () => {
    const asked = readEmailFilter(new URLSearchParams('from=hello%40example.com'));
    expect(asked.sender).toBe('hello@example.com');
    expect(asked.filter).toEqual({ from: 'hello@example.com' });
  });
  it('knows the problems filter in any order and keeps other combinations', () => {
    expect(readStatus('failed,bounced,complained,delivery_delayed,suppressed')).toBe(problems);
    expect(readStatus('bounced,sent')).toBe('sent,bounced');
    expect(readStatus(null)).toBe('');
  });
  it('carries the list, but not its page, to the email someone opens', () => {
    expect(emailPlace(new URLSearchParams('status=held&after=x&tag=a:b'))).toBe(
      '?status=held&tag=a%3Ab',
    );
    expect(emailPlace(new URLSearchParams('after=x'))).toBe('');
  });
});

describe('tags', () => {
  it('reads and writes name:value', () => {
    expect(readTags('category:receipt, urgent , ')).toEqual([
      { name: 'category', value: 'receipt' },
      { name: 'urgent', value: '' },
    ]);
    expect(tagText({ name: 'urgent', value: '' })).toBe('urgent');
    expect(tagHref({ name: 'category', value: 'receipt' })).toBe('/emails?tag=category%3Areceipt');
  });
});

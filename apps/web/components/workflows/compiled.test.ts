import { describe, expect, it } from 'vitest';
import { fillSample, translatedKeys } from './compiled';

describe('a preview with sample values', () => {
  it('fills in what the sample has and leaves the rest as it is written', () => {
    const sample = { payload: { order: 'A<1>', buyer: { name: 'Awa' } }, subscriber: {} };
    expect(
      fillSample('{{payload.order}} {{{ payload.buyer.name }}} {{subscriber.firstName}}', sample),
    ).toBe('A&lt;1&gt; Awa {{subscriber.firstName}}');
    expect(fillSample("{{payload.order|default('x')}}", sample)).toBe('A&lt;1&gt;');
  });

  it('finds the translated texts a step uses', () => {
    expect(
      translatedKeys({ subject: '{{t.hello}} {{ t.order.title }}', body: '<p>{{{t.hello}}}</p>' }),
    ).toEqual(['hello', 'order.title']);
  });
});

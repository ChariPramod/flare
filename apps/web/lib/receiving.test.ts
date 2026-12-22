import { describe, expect, it } from 'vitest';
import {
  conditionText,
  rawMessage,
  recipientText,
  replyRecipients,
  rulePattern,
  targetText,
  type ReceivingRule,
} from './receiving';

const rule: ReceivingRule = {
  id: 'r1',
  recipient: '*@in.acme.test',
  forward: { from: 'team@acme.test', to: ['a@b.test', 'c@d.test'] },
  webhook_id: null,
  inbox_id: null,
  enabled: true,
  created_at: '2026-12-01T09:00:00Z',
};
const hook = { ...rule, recipient: 'help@in.acme.test', forward: null, webhook_id: 'w1' };

describe('receiving rules', () => {
  it('names who a rule is for and where it sends', () => {
    expect(recipientText(rule)).toBe('Everything at in.acme.test');
    expect(recipientText(hook)).toBe('help@in.acme.test');
    expect(targetText(rule)).toBe('a@b.test, c@d.test');
    expect(targetText(hook)).toBe('Webhook');
    expect(targetText(hook, [{ id: 'w1', name: null, endpoint: 'https://x.test' }])).toBe(
      'https://x.test',
    );
    expect(targetText({ ...hook, webhook_id: null, inbox_id: 'i1' })).toBe('Team inbox');
  });
  it('builds the recipient pattern from what a person types', () => {
    const read = (typed: string) => rulePattern(typed, 'in.acme.test');
    expect(read(' ').pattern).toBe('*@in.acme.test');
    expect(read('Support').pattern).toBe('support@in.acme.test');
    expect(read('ticket-*').pattern).toBe('ticket-*@in.acme.test');
    expect(read('help@in.acme.test').pattern).toBe('help@in.acme.test');
    expect(read('help@other.test').problem).toBe('Use an address at in.acme.test.');
    expect(read('two words').problem).toContain('before the @');
  });
  it('says why a rule would or would not run', () => {
    const condition = { expected: 'a@b.test', found: 'c@b.test', matched: false } as const;
    expect(conditionText({ ...condition, condition: 'recipient' })).toBe(
      'It was sent to c@b.test, and the rule is for a@b.test.',
    );
    expect(
      conditionText({
        condition: 'message',
        expected: 'ordinary message',
        found: 'automatic message',
        matched: false,
      }),
    ).toBe('It is not forwarded, to avoid a loop: automatic message.');
  });
  it('keeps a typed address on its own header line', () => {
    expect(rawMessage('a@b.test\r\nBcc: x@y.test', 'c@d.test')).toContain(
      'From: a@b.test Bcc: x@y.test\r\nTo: c@d.test\r\n',
    );
  });
});

it('replies to the reply address and lists the other people once', () => {
  const view = {
    from: 'Ada <ada@x.test>',
    to: ['help@in.acme.test', 'Bo <bo@x.test>'],
    cc: ['bo@x.test', 'ada@x.test'],
    reply_to: [],
    simulated: false,
    spam: null,
  };
  expect(replyRecipients(view, 'help@in.acme.test')).toEqual({
    to: ['Ada <ada@x.test>'],
    others: ['Bo <bo@x.test>'],
  });
  expect(replyRecipients({ ...view, reply_to: ['desk@x.test'] }, 'help@in.acme.test').to).toEqual([
    'desk@x.test',
  ]);
});

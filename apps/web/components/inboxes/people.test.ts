import { describe, expect, it } from 'vitest';
import {
  answerTo,
  counterpart,
  draftTitle,
  isOurs,
  listNames,
  named,
  otherWriter,
  readPerson,
} from './people';

const ours = ['support@acme.test', null];
const email = {
  direction: 'inbound',
  from: 'Jonas Berg <jonas@example.org>',
  to: ['Support <Support@Acme.test>', 'mina@example.org'],
  cc: ['Jonas <JONAS@example.org>', 'stock@example.org', 'mina@example.org'],
  reply_to: [] as string[],
};

describe('people in an email', () => {
  it('reads a name and an address', () => {
    expect(readPerson('"Berg, Jonas" <jonas@example.org>')).toEqual({
      name: 'Berg, Jonas',
      address: 'jonas@example.org',
    });
    expect(readPerson(' jonas@example.org ').name).toBe('jonas@example.org');
  });

  it('knows our own address in any case', () => {
    expect(isOurs('SUPPORT@acme.test', ours)).toBe(true);
    expect(isOurs('other@acme.test', ours)).toBe(false);
  });

  it('shows the other side of a conversation', () => {
    expect(counterpart(email, ours)).toMatchObject({ answered: false, others: 0 });
    expect(
      counterpart({ from: 'support@acme.test', to: ['Mina <mina@example.org>', 'b@x.test'] }, ours),
    ).toEqual({
      person: { name: 'Mina', address: 'mina@example.org' },
      answered: true,
      others: 1,
    });
    expect(counterpart({ from: null, to: [] }, ours).person.name).toBe('Unknown sender');
  });

  it('keeps the name that belongs to an address', () => {
    const known = ['jonas@example.org', email.from];
    expect(named('JONAS@example.org', known)).toBe(email.from);
    expect(named('mina@example.org', known)).toBe('mina@example.org');
  });

  it('answers the sender and lists everybody else once', () => {
    expect(answerTo(email, ours)).toEqual({
      to: ['jonas@example.org'],
      others: ['mina@example.org', 'stock@example.org'],
    });
  });

  it('follows the reply address', () => {
    expect(answerTo({ ...email, reply_to: ['desk@example.org'] }, ours).to).toEqual([
      'desk@example.org',
    ]);
  });

  it('writes to the same people after our own email', () => {
    const sent = {
      ...email,
      direction: 'outbound',
      from: 'support@acme.test',
      to: ['jonas@example.org'],
      cc: ['mina@example.org', 'support@acme.test'],
    };
    expect(answerTo(sent, ours)).toEqual({
      to: ['jonas@example.org'],
      others: ['mina@example.org'],
    });
  });

  it('shortens long lists', () => {
    expect(listNames(['support@acme.test', 'a@x.test'], ours, 'us')).toBe('us, a@x.test');
    expect(listNames(['a@x', 'b@x', 'c@x', 'd@x'], ours, 'us')).toBe('a@x, b@x and 2 others');
  });
});

describe('who wrote a draft', () => {
  const person = (id: string) => ({ type: 'person' as const, id, name: 'Grace Hopper' });
  const draft = { author: 'user' as const, needs_approval: false };

  it('names a colleague, not the reader', () => {
    expect(otherWriter(person('grace'), 'me')).toBe('Grace Hopper');
    expect(otherWriter(person('me'), 'me')).toBe('');
    expect(otherWriter(null, 'me')).toBe('');
  });

  it('titles each kind of draft', () => {
    expect(draftTitle({ ...draft, created_by: person('me') }, 'me')).toBe('Your draft, not sent');
    expect(draftTitle({ ...draft, created_by: person('grace') }, 'me')).toBe(
      'Draft by Grace Hopper, not sent',
    );
    expect(draftTitle({ ...draft, created_by: null }, 'me')).toBe('Draft, not sent');
    expect(draftTitle({ author: 'agent', needs_approval: true, created_by: null }, 'me')).toBe(
      'Your assistant wrote this answer',
    );
  });
});

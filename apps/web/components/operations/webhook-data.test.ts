import { describe, expect, it } from 'vitest';
import {
  changesServer,
  groupIsWhole,
  headerProblem,
  headersOf,
  isChosen,
  toggleEvent,
  toggleGroup,
  unknownEvents,
  webhookName,
} from './webhook-data';

const types = ['email.sent', 'email.opened', 'domain.created', 'inbox.thread.created'];

describe('choosing events', () => {
  it('reads whole groups and everything', () => {
    expect(isChosen(['email.*'], 'email.sent')).toBe(true);
    expect(isChosen(['inbox.thread.*'], 'inbox.thread.created')).toBe(true);
    expect(isChosen(['*'], 'domain.created')).toBe(true);
    expect(isChosen(['email.sent'], 'email.opened')).toBe(false);
    expect(groupIsWhole(['*'], 'domain')).toBe(true);
    expect(groupIsWhole(['email.sent', 'email.opened'], 'email')).toBe(false);
  });
  it('replaces single events by their group', () => {
    expect(toggleGroup(['email.sent', 'domain.created'], 'email', types)).toEqual([
      'domain.created',
      'email.*',
    ]);
    expect(toggleGroup(['email.*'], 'email', types)).toEqual([]);
  });
  it('keeps the rest of a group when one event leaves it', () => {
    expect(toggleEvent(['email.*'], 'email.sent', types)).toEqual(['email.opened']);
    expect(toggleEvent(['*'], 'email.sent', types)).toEqual([
      'domain.*',
      'inbox.*',
      'email.opened',
    ]);
    expect(toggleGroup(['*'], 'domain', types)).toEqual(['email.*', 'inbox.*']);
  });
  it('adds and removes one event', () => {
    expect(toggleEvent([], 'email.sent', types)).toEqual(['email.sent']);
    expect(toggleEvent(['email.sent'], 'email.sent', types)).toEqual([]);
  });
  it('names events that Flare does not know', () => {
    expect(unknownEvents(['email.*', 'order.paid'], types)).toEqual(['order.paid']);
  });
});

it('asks for headers again only when the server changes', () => {
  expect(changesServer('https://a.com/one', 'https://a.com/two')).toBe(false);
  expect(changesServer('https://a.com/one', 'https://b.com/one')).toBe(true);
  expect(changesServer('https://a.com/one', 'https:/')).toBe(false);
});

it('checks and sends header rows', () => {
  expect(headerProblem({ name: '', value: '' })).toBeUndefined();
  expect(headerProblem({ name: '', value: 'secret' })).toBe('Give this header a name');
  expect(headerProblem({ name: 'x-key', value: ' ' })).toBe(
    'Enter the value, or remove this header',
  );
  expect(
    headersOf([
      { name: ' x-key ', value: ' one ' },
      { name: '', value: '' },
    ]),
  ).toEqual({ 'x-key': 'one' });
});

it('falls back to the host for a webhook without a name', () => {
  expect(webhookName({ name: null, endpoint: 'https://a.com/hooks' })).toBe('a.com');
});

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
  explainAttempt,
  listenersOf,
  objectOf,
  shownEvents,
  type Webhook,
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

it('finds the thing an event is about', () => {
  const of = (type: string, data: object) => objectOf(JSON.stringify({ type, data }));
  expect(of('email.bounced', { email_id: 'e1' })).toEqual({ kind: 'email', place: { id: 'e1' } });
  expect(of('email.received', { email_id: 'i1' })).toEqual({
    kind: 'inbound',
    place: { id: 'i1' },
  });
  expect(of('contact.updated', { id: 'c1' })!.kind).toBe('contact');
  expect(of('contact.deleted', { id: 'c1' })).toBeNull();
  expect(of('webhook.test', { message: 'Hi' })).toBeNull();
  expect(objectOf('not json')).toBeNull();
  expect(objectOf('null')).toBeNull();
});

it('names who gets an event', () => {
  const webhook = (id: string, ...events: string[]) => ({ id, events }) as Webhook;
  const all = [webhook('a', 'email.*'), webhook('b', 'domain.created'), webhook('c', '*')];
  expect(listenersOf(all, 'email.sent').map(({ id }) => id)).toEqual(['a', 'c']);
});

it('explains an answer only when the event did not arrive', () => {
  expect(explainAttempt(204)).toBeNull();
  expect(explainAttempt(302)).toContain('redirects');
  expect(explainAttempt(null)).toContain('15 seconds');
  expect(explainAttempt(503)).toContain('its own logs');
  expect(explainAttempt(418)).toContain('refused the event');
});

it('shows as many event names as fit, and counts the rest', () => {
  expect(shownEvents(['email.*', 'contact.*', 'broadcast.*'])).toEqual({
    shown: ['email.*', 'contact.*'],
    more: 1,
  });
  expect(shownEvents(['email.bounced', 'email.delivered'])).toEqual({
    shown: ['email.bounced'],
    more: 1,
  });
  expect(shownEvents(['*'])).toEqual({ shown: ['*'], more: 0 });
});

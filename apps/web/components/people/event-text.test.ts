import { expect, it } from 'vitest';
import { actorHref, actorText, isFlare } from '../monitoring/actor';
import { aboutEvent, eventHref } from './event-text';

it('says what an event is about', () => {
  expect(aboutEvent({ subject: 'Hello', to: ['a@b.co', 'c@d.co'] })).toBe('Hello · a@b.co, c@d.co');
  expect(aboutEvent({ name: 'example.org' })).toBe('example.org');
  expect(aboutEvent({ email: 'a@b.co' })).toBe('a@b.co');
  expect(aboutEvent({ workflowId: 'welcome', subscriberId: 'ada' })).toBe('welcome · ada');
  expect(aboutEvent({})).toBeUndefined();
});

it('links an event to the thing it changed', () => {
  expect(eventHref('email.sent', { email_id: 'e1' })).toBe('/emails/e1');
  expect(eventHref('email.received', { email_id: 'e1' })).toBe('/inbound/e1');
  expect(eventHref('broadcast.sent', { id: 'b1' })).toBe('/broadcasts/b1');
  expect(eventHref('domain.created', { id: 'd1' })).toBe('/domains/d1');
  expect(eventHref('domain.deleted', { id: 'd1' })).toBeUndefined();
  expect(eventHref('topic.created', { id: 't1' })).toBeUndefined();
});

it('names who did something', () => {
  expect(actorText({ type: 'person', id: '1', name: 'Ada' })).toBe('Ada');
  expect(actorText({ type: 'api_key', id: '1', name: 'Shop' })).toBe('API key Shop');
  expect(actorText({ type: 'api_key', id: '1', name: null })).toBe('A deleted API key');
  expect(actorText({ type: 'system', id: null, name: 'Flare' })).toBe('Flare');
  expect(actorText(null)).toBeUndefined();
  const contact = { type: 'system', id: null, name: 'The contact' } as const;
  expect(actorText(contact)).toBe('The contact');
  expect([isFlare(contact), isFlare({ ...contact, name: 'Flare' })]).toEqual([false, true]);
  expect(actorHref({ type: 'automation', id: 'a1', name: 'Welcome' })).toBe('/automations/a1');
  expect(actorHref({ type: 'automation', id: null, name: null })).toBeUndefined();
  expect(actorHref({ type: 'person', id: '1', name: 'Ada' })).toBeUndefined();
});

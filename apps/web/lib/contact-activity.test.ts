import { expect, it } from 'vitest';
import { eventStory, visibleEvents, type ContactEvent } from './contact-activity';

const event = (type: string, rest: Partial<ContactEvent> = {}): ContactEvent => ({
  id: type,
  type,
  created_at: '',
  ...rest,
});
const email = { id: 'e1', subject: 'Winter news' };

it('tells what happened to an email in plain words', () => {
  expect(
    eventStory(event('email.clicked', { email: { ...email, link: 'https://a.test' } })),
  ).toEqual({
    tone: 'sage',
    before: 'Clicked a link in',
    after: undefined,
    subject: 'Winter news',
    href: '/emails/e1',
    detail: 'https://a.test',
  });
  expect(eventStory(event('email.bounced', { email }))).toMatchObject({
    tone: 'red',
    after: 'came back',
  });
  expect(eventStory(event('email.new_kind', { email: { id: null } }))).toMatchObject({
    after: 'new kind',
    subject: 'an email without a subject',
    href: undefined,
  });
});
it('names lists, topics and automations, also after they were deleted', () => {
  expect(
    eventStory(event('segment.added', { segment: { id: 'l1', name: 'Customers' } })),
  ).toMatchObject({ subject: 'Customers', href: '/audience/contacts?list_id=l1' });
  expect(eventStory(event('automation.started', { automation: { id: 'a1' } }))).toMatchObject({
    subject: 'one that was deleted',
    href: undefined,
  });
  expect(eventStory(event('contact.unsubscribed'))).toEqual({
    tone: 'amber',
    before: 'Unsubscribed',
  });
  expect(eventStory(event('contact.renamed_twice')).before).toBe('Contact renamed twice');
});
it('leaves out that an email was sent when it also arrived', () => {
  const events = [
    event('email.delivered', { email }),
    event('email.sent', { email }),
    event('email.sent', { email: { id: 'e2' } }),
  ];
  expect(visibleEvents(events)).toEqual([events[0], events[2]]);
});
it('opens the run of an automation and the people of a topic', () => {
  const automation = { id: 'a1', name: 'Welcome', run_id: 'r1', status: 'completed' };
  expect(eventStory(event('automation.started', { automation }))).toMatchObject({
    href: '/automations/a1',
    run: { href: '/automations/runs/r1', status: 'completed' },
  });
  expect(
    eventStory(event('topic.opted_in', { topic: { id: 't1', name: 'Events' } })),
  ).toMatchObject({ href: '/audience/contacts?topic_id=t1' });
});

import { expect, it } from 'vitest';
import {
  contactCreated,
  eventHref,
  knownEvents,
  samplePayload,
  sendEventCall,
  type EventDefinition,
} from './events';
import type { Definition } from './sequence';

const definition = (trigger: string, steps: object[] = []) =>
  ({ trigger, entry: null, steps }) as unknown as Definition;
const orderPaid: EventDefinition = {
  id: 'e1',
  name: 'order_paid',
  schema: { amount: 'number', currency: 'string', note: 'string' },
  created_at: '',
  updated_at: '',
};
const trial = {
  id: 'a1',
  name: 'Trial',
  enabled: true,
  definition: definition('trial_started', [
    { id: 'one', type: 'wait_for_event', event: 'order_paid' },
    { id: 'two', type: 'wait_for_event', event: 'order_paid' },
  ]),
};

it('lists every event with what it starts and which runs wait for it', () => {
  const events = knownEvents([orderPaid], [trial]);
  expect(events.map(({ name }) => name)).toEqual([contactCreated, 'order_paid', 'trial_started']);
  expect(events[1]).toMatchObject({ definition: orderPaid, starts: [], continues: [{ id: 'a1' }] });
  expect(events[1]!.continues).toHaveLength(1);
  expect(events[2]).toMatchObject({ starts: [{ id: 'a1', enabled: true }], continues: [] });
});
it('writes example data that the event accepts and the conditions read', () => {
  expect(samplePayload(orderPaid.schema)).toEqual({ amount: 12500, currency: 'XOF', note: 'text' });
  const uses = definition('order_paid', [
    { id: 'one', type: 'condition', condition: { '==': [{ var: 'event.plan' }, 'team'] } },
    { id: 'two', type: 'condition', condition: { '!': [{ var: 'event.paid' }] } },
    { id: 'three', type: 'condition', condition: { '==': [{ var: 'contact.city' }, 'Abidjan'] } },
  ]);
  expect(samplePayload(null, uses)).toEqual({ plan: 'team', paid: 'text' });
  expect(samplePayload(undefined)).toEqual({});
});
it('sends an event with one request and links to its page', () => {
  expect(sendEventCall('order_paid', { order: '1042' })).toEqual({
    method: 'POST',
    path: '/events/send',
    idempotent: true,
    body: { event: 'order_paid', email: 'ada@example.com', payload: { order: '1042' } },
  });
  expect(eventHref('order paid')).toBe('/automations?view=events&event=order+paid');
});

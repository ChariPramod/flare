import { describe, expect, it } from 'vitest';
import type { Workflow } from '../../lib/api';
import { payloadFields, typeScriptOf } from './payload';

const workflow = {
  workflowId: 'order-shipped',
  payloadSchema: {
    type: 'object',
    required: ['order', 'buyer'],
    properties: {
      order: { type: 'string', description: 'Order number' },
      express: { type: 'boolean' },
      note: { type: 'string' },
      buyer: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      lines: {
        type: 'array',
        items: { type: 'object', properties: { label: { type: 'string' } } },
      },
      currency: { type: 'string', enum: ['XOF', 'EUR'] },
    },
  },
  steps: [
    {
      stepId: 'mail',
      name: 'Email',
      type: 'email',
      controlValues: {
        subject: '{{payload.order}} for {{ payload.buyer.name }}',
        body: '{{payload.note}} {{payload.gift|default("none")}} {% if payload.coupon %}{{payload.coupon}}{% endif %}',
        skip: { '!': { var: 'payload.express' } },
      },
    },
  ],
} as unknown as Workflow;

describe('the payload a trigger carries', () => {
  const fields = payloadFields(workflow);
  const field = (path: string) => fields.find((item) => item.path === path);

  it('lists every value with its type, and where it is used', () => {
    expect(field('order')).toMatchObject({
      type: 'string',
      required: true,
      description: 'Order number',
      usedIn: [{ stepId: 'mail', name: 'Email' }],
      breaks: false,
    });
    expect(field('buyer.name')).toMatchObject({ required: true, breaks: false });
    expect(field('express')).toMatchObject({ required: false, breaks: false });
    expect(field('currency')).toMatchObject({ choices: ['XOF', 'EUR'], usedIn: [] });
  });

  it('finds a value that a trigger may leave out although a step prints it', () => {
    expect(field('note')).toMatchObject({ listed: true, breaks: true });
    expect(field('gift')).toMatchObject({ listed: false, breaks: false });
    expect(field('coupon')).toMatchObject({ listed: false, breaks: false });
  });

  it('writes the schema as a TypeScript type', () => {
    expect(typeScriptOf(workflow)).toBe(
      [
        'type OrderShippedPayload = {',
        '  order: string;',
        '  express?: boolean;',
        '  note?: string;',
        '  buyer: {',
        '    name: string;',
        '  };',
        '  lines?: {',
        '    label?: string;',
        '  }[];',
        '  currency?: "XOF" | "EUR";',
        '};',
      ].join('\n'),
    );
    expect(typeScriptOf({ ...workflow, workflowId: '2fa', payloadSchema: {} })).toBe(
      'type _2faPayload = Record<string, unknown>;',
    );
  });
});

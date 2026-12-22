import { describe, expect, it } from 'vitest';
import {
  copyOf,
  moveTo,
  newStep,
  payloadVariables,
  samplePayload,
  stepCondition,
  stepKinds,
  stepSummary,
} from './steps';

const step = (type: string, controlValues: Record<string, unknown>) => ({
  stepId: 'a',
  name: 'A',
  type,
  controlValues,
});

describe('workflow steps', () => {
  it.each([
    [
      'email',
      { subject: 'Welcome {{ subscriber.firstName }}' },
      'Welcome {{ subscriber.firstName }}',
    ],
    ['delay', { type: 'regular', amount: 2, unit: 'hours' }, 'Wait 2 hours'],
    ['delay', { type: 'regular', amount: 1, unit: 'days' }, 'Wait 1 day'],
    ['delay', { type: 'dynamic', dynamicKey: 'payload.sendAt' }, 'Wait until payload.sendAt'],
    ['delay', {}, 'No wait set yet'],
    ['digest', { amount: 30, unit: 'minutes' }, 'Collect events for 30 minutes'],
    ['throttle', { amount: 1, unit: 'hours', threshold: 3 }, 'At most 3 every hour'],
    ['http_request', { method: 'GET', url: 'https://a.example' }, 'GET https://a.example'],
    ['in_app', { body: '<b>Hello</b>  there' }, 'Hello there'],
    ['sms', {}, 'No message yet'],
  ])('describes %s in one line', (type, values, text) => {
    expect(stepSummary(step(type, values))).toBe(text);
  });

  it('names the condition of a step', () => {
    expect(
      stepCondition(step('in_app', { skip: { '!=': [{ var: 'payload.plan' }, 'pro'] } })),
    ).toBe('Only if payload.plan is pro');
  });

  it('makes steps the API accepts', () => {
    for (const { type } of stepKinds)
      expect(newStep(type).stepId).toMatch(/^[a-z][a-z0-9_-]{0,99}$/);
    const first = newStep('email');
    const copy = copyOf(first);
    expect(copy.stepId).not.toBe(first.stepId);
    expect(copy.controlValues).toEqual(first.controlValues);
    expect(copy.controlValues).not.toBe(first.controlValues);
  });

  it('moves a step to its new place', () => {
    expect(moveTo(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveTo(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
  });

  it('reads variables and an example from the payload schema', () => {
    const schema = {
      type: 'object',
      properties: {
        order: { type: 'integer' },
        plan: { type: 'string', enum: ['free', 'pro'] },
        ship: { type: 'object', properties: { city: { type: 'string', default: 'Abidjan' } } },
      },
    };
    expect(payloadVariables(schema)).toEqual([
      { path: 'payload.order', type: 'integer' },
      { path: 'payload.plan', type: 'string' },
      { path: 'payload.ship.city', type: 'string' },
    ]);
    expect(samplePayload(schema)).toEqual({ order: 1, plan: 'free', ship: { city: 'Abidjan' } });
    expect(samplePayload({ type: 'object' })).toEqual({});
  });
});

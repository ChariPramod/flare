import type { ApiCall } from '../../lib/request-code';

export type Recipient =
  | string
  | string[]
  | { type: 'Topic'; topicKey: string }
  | { subscriberId: string; [field: string]: string };
export type Trigger = {
  name: string;
  to: Recipient;
  payload: unknown;
  overrides?: Record<string, unknown>;
  context?: Record<string, unknown>;
};

const filled = (value?: Record<string, unknown>) => value && Object.keys(value).length > 0;

export const triggerCall = ({ name, to, payload, overrides, context }: Trigger): ApiCall => ({
  method: 'POST',
  path: '/v1/events/trigger',
  body: {
    name,
    to,
    payload,
    ...(filled(overrides) && { overrides }),
    ...(filled(context) && { context }),
  },
  idempotent: true,
});

export const bulkCall = (triggers: Trigger[]): ApiCall => ({
  method: 'POST',
  path: '/v1/events/trigger/bulk',
  body: triggers,
  idempotent: true,
});

import { expect, it } from 'vitest';
import type { Workflow } from '../../lib/api';
import { channelsWithout, readiness } from './readiness';

const workflow = (values: Partial<Workflow> = {}) =>
  ({
    workflowId: 'order',
    name: 'Order',
    active: true,
    payloadSchema: {},
    steps: [
      {
        stepId: 'mail',
        name: 'Email',
        type: 'email',
        controlValues: { subject: 'Hi', layoutIdentifier: 'frame', layoutVersion: 1 },
      },
      { stepId: 'text', name: 'Text', type: 'sms', controlValues: { body: 'Hi' } },
    ],
    ...values,
  }) as unknown as Workflow;
const sms = { channel: 'sms', active: true };

it('has nothing to say about a workflow that is ready', () => {
  expect(readiness({ workflow: workflow(), integrations: [sms] })).toEqual([]);
});

it('leads to the place where each problem is fixed', () => {
  const problems = readiness({
    workflow: workflow({ active: false }),
    languages: [
      { locale: 'fr_FR', missing: 1 },
      { locale: 'de_DE', missing: 0 },
    ],
    layouts: [{ identifier: 'frame', name: 'Frame', current_version: 2 }],
  });
  expect(problems.map(({ key, stops }) => [key, stops])).toEqual([
    ['inactive', true],
    ['step:text', true],
    ['language:fr_FR', false],
    ['layout:mail', false],
  ]);
  expect(problems.map(({ fix }) => fix?.href ?? fix?.tab)).toEqual([
    'settings',
    '/integrations?channel=sms',
    '/translations?workflow=order&locale=fr_FR&missing=1',
    '/layouts/frame',
  ]);
});

it('does not count a provider that is switched off, and email needs none', () => {
  expect(channelsWithout(['in_app', 'email', 'sms'], [{ ...sms, active: false }])).toEqual(['sms']);
});

import type { Workflow } from '../../lib/api';

export type Starter = {
  id: string;
  title: string;
  description: string;
  definition: Partial<Workflow>;
};

export const starters: Starter[] = [
  { id: 'blank', title: 'Blank', description: 'No steps yet.', definition: { steps: [] } },
  {
    id: 'welcome',
    title: 'Welcome',
    description: 'An email at once, a tip in the app a day later.',
    definition: {
      description: 'Greets a new person and helps them start.',
      tags: ['onboarding'],
      steps: [
        {
          stepId: 'hello',
          name: 'Welcome email',
          type: 'email',
          controlValues: {
            subject: 'Welcome, {{subscriber.firstName}}',
            body: '<p>Hi {{subscriber.firstName}},</p><p>Good to have you here.</p>',
          },
        },
        {
          stepId: 'wait',
          name: 'Wait a day',
          type: 'delay',
          controlValues: { type: 'regular', amount: 1, unit: 'days' },
        },
        {
          stepId: 'tip',
          name: 'First tip',
          type: 'in_app',
          controlValues: {
            subject: 'A good first step',
            body: 'Invite a teammate, so you can work together.',
          },
        },
      ],
    },
  },
  {
    id: 'order',
    title: 'Order update',
    description: 'A note in the app and an email.',
    definition: {
      description: 'Tells a customer that their order moved on.',
      tags: ['orders'],
      payloadSchema: {
        type: 'object',
        properties: { order: { type: 'string' }, status: { type: 'string' } },
      },
      steps: [
        {
          stepId: 'note',
          name: 'In-app note',
          type: 'in_app',
          controlValues: {
            subject: 'Order {{payload.order}} is {{payload.status}}',
            body: 'We will tell you when something changes.',
          },
        },
        {
          stepId: 'mail',
          name: 'Order email',
          type: 'email',
          controlValues: {
            subject: 'Order {{payload.order}} is {{payload.status}}',
            body: '<p>Hi {{subscriber.firstName}},</p><p>Your order {{payload.order}} is {{payload.status}}.</p>',
          },
        },
      ],
    },
  },
  {
    id: 'digest',
    title: 'Daily digest',
    description: 'Collects events for a day, then sends one email.',
    definition: {
      description: 'Puts the events of a day in one email.',
      tags: ['digest'],
      steps: [
        {
          stepId: 'collect',
          name: 'Collect for a day',
          type: 'digest',
          controlValues: { type: 'regular', amount: 1, unit: 'days' },
        },
        {
          stepId: 'mail',
          name: 'Digest email',
          type: 'email',
          controlValues: {
            subject: 'What happened today',
            body: '<p>Hi {{subscriber.firstName}},</p><p>Here is what you missed today.</p>',
          },
        },
      ],
    },
  },
  {
    id: 'security',
    title: 'Security alert',
    description: 'Critical: reaches people who turned channels off.',
    definition: {
      description: 'Warns a person about a new sign-in.',
      tags: ['security'],
      critical: true,
      payloadSchema: { type: 'object', properties: { city: { type: 'string' } } },
      steps: [
        {
          stepId: 'mail',
          name: 'Security email',
          type: 'email',
          controlValues: {
            subject: 'New sign-in to your account',
            body: '<p>Somebody signed in from {{payload.city}}. If this was not you, change your password.</p>',
          },
        },
        {
          stepId: 'note',
          name: 'In-app alert',
          type: 'in_app',
          controlValues: {
            subject: 'New sign-in from {{payload.city}}',
            body: 'If this was not you, change your password.',
          },
        },
      ],
    },
  },
];

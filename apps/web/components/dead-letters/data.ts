import { hrefOf } from '../../lib/connections';
import { explainAttempt } from '../operations/webhook-data';

export type Failure = {
  id: string;
  kind: string;
  status: string;
  error: string | null;
  attempts: number;
  created_at: string;
  redrivable: boolean;
  name?: string | null;
  parent_id?: string | null;
};
export type Cause = {
  kind: string;
  cause: string;
  error: string | null;
  count: number;
  redrivable: number;
  first_at: string;
  last_at: string;
};
export type Place = { label: string; href: string };
type Help = { title: string; fix: string; link?: Place };

type Kind = { name: string; many: string; title: string; fix: string; again: string };
const kinds: Record<string, Kind> = {
  workflow: {
    name: 'Notification',
    many: 'Notifications',
    title: 'A step of the workflow failed',
    fix: 'Every try of one step failed. Open the run to see which step, and the answer it got.',
    again: 'The run goes on from the step that failed. Steps that worked are not repeated.',
  },
  email: {
    name: 'Email',
    many: 'Emails',
    title: 'An email could not be sent',
    fix: 'Open the email: every try is listed there with the answer of the receiving server.',
    again: 'The email goes to the recipients that failed, not to the others.',
  },
  webhook: {
    name: 'Webhook delivery',
    many: 'Webhook deliveries',
    title: 'Your server did not take an event',
    fix: 'Flare tried eight times over about 28 hours. Repair your endpoint first, then send the event again.',
    again: 'The event is sent again with the same ID, up to eight times. The webhook has to be on.',
  },
  inbound: {
    name: 'Received email',
    many: 'Received emails',
    title: 'A received email could not be read',
    fix: 'The email arrived, but Flare could not read or keep it. Open it to see what is there.',
    again: 'Flare reads the original message again.',
  },
  forward: {
    name: 'Forwarded email',
    many: 'Forwarded emails',
    title: 'A received email could not be passed on',
    fix: 'The email arrived, but forwarding it failed. Check the address it goes to in the receiving rule.',
    again: 'Flare forwards the email again.',
  },
  automation: {
    name: 'Automation run',
    many: 'Automation runs',
    title: 'A step of the automation failed',
    fix: 'Every try of one step failed. Open the run to see which step, and why.',
    again: 'The run goes on from the step that failed.',
  },
  publication: {
    name: 'Published change',
    many: 'Published changes',
    title: 'A change did not reach the other environment',
    fix: 'Correct the change, then use Publish changes at the top of the page. It cannot be tried again from here.',
    again: '',
  },
};
const unknownKind: Kind = {
  name: 'Task',
  many: 'Tasks',
  title: 'A task failed',
  fix: 'The reason that was recorded is below.',
  again: 'Flare tries it again from the start.',
};
export const kindOf = (kind: string) => kinds[kind] ?? unknownKind;
export const failureKinds = Object.keys(kinds);

const channels: Record<string, string> = {
  sms: 'text message',
  chat: 'chat',
  push: 'push',
  email: 'email',
  in_app: 'in-app',
};
const integrations = { label: 'Open Integrations', href: '/integrations' };

const answerIn = (text: string) => /(?:HTTP|status) (\d{3})/.exec(text)?.[1];

export function explainCause({ kind, error }: Pick<Cause, 'kind' | 'error'>): Help {
  if (!answerIn(error ?? '')) return explainFailure({ kind, error });
  return kind === 'webhook'
    ? {
        title: 'Your server answered with an error',
        fix: 'Open one to see the answer and what it means. Repair your server first, then send the events again.',
      }
    : {
        title: 'A server called by a step answered with an error',
        fix: 'Open one to see the address and its answer. Repair that side, then try again.',
      };
}

export function explainFailure({ kind, error }: Pick<Failure, 'kind' | 'error'>): Help {
  const usual = kindOf(kind);
  const text = error ?? '';
  const channel = /no active (\w+) integration/.exec(text)?.[1];
  if (channel) {
    const name = channels[channel] ?? channel;
    return {
      title: `No ${name} provider is connected`,
      fix: `A workflow has a ${name} step, but this environment has nothing to send it with. Add an integration for it, then try again.`,
      link: integrations,
    };
  }
  if (text.includes('no sender for workflow emails'))
    return {
      title: 'Workflow emails have no sender',
      fix: 'Add an email integration with a sender on a verified domain, then try again.',
      link: integrations,
    };
  if (text.includes('host does not resolve'))
    return kind === 'webhook'
      ? {
          title: 'The address of your webhook does not exist',
          fix: 'DNS does not know its host name. Correct the address, then send the event again.',
        }
      : {
          title: 'The address called by a step does not exist',
          fix: 'DNS does not know its host name. Open the run to see the address, correct it, then try again.',
        };
  const answered = answerIn(text);
  if (kind === 'webhook') {
    const advice = explainAttempt(answered ? Number(answered) : null);
    return {
      title: answered ? `Your server answered ${answered}` : 'Your server could not be reached',
      fix: `${advice ?? usual.fix} Then send the event again.`,
    };
  }
  if (answered)
    return {
      title: `The server called by a step answered ${answered}`,
      fix: 'Open the run to see the address and its answer. Repair that side, then try again.',
    };
  return { title: usual.title, fix: usual.fix };
}

export function placeOf({ kind, id, parent_id }: Failure): Place | null {
  switch (kind) {
    case 'workflow':
      return { label: 'Open the run', href: hrefOf('workflow-run', { id, parent_id }) };
    case 'email':
      return { label: 'Open the email', href: hrefOf('email', { id }) };
    case 'webhook':
      return { label: 'Open the delivery', href: hrefOf('webhook-delivery', { id, parent_id }) };
    case 'automation':
      return { label: 'Open the run', href: hrefOf('automation-run', { id }) };
    case 'inbound':
      return { label: 'Open the email', href: hrefOf('inbound', { id }) };
    case 'forward':
      return parent_id
        ? { label: 'Open the email', href: hrefOf('inbound', { id: parent_id }) }
        : null;
    default:
      return null;
  }
}

export function whyNoRetry({ kind }: Pick<Failure, 'kind'>) {
  if (kind === 'email')
    return 'Flare does not send this one again. The receiving server may already have taken it, or its content was deleted. Send a new email if it did not arrive.';
  if (kind === 'webhook')
    return 'The webhook is switched off. Switch it on, then send the event again.';
  if (kind === 'workflow')
    return 'This run failed more than 30 days ago. Trigger the workflow again.';
  return kindOf(kind).fix;
}

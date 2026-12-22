import { localToday, addDays } from '../ds/dates';
import type { Volume } from '../side-panel/sections/numbers';

export type SendingPolicy = {
  state: 'pending_review' | 'approved' | 'suspended';
  daily_limit: number;
  per_minute_limit: number;
  usage: { reserved: number; sent_24h: number };
  feedback: { recipients_24h: number; hard_bounces: number; complaints: number; unknown: number };
};
export type Domain = {
  id: string;
  name: string;
  status: string;
  sending: boolean;
  readiness?: { blockers: string[]; transports: { ready: boolean; blockers: string[] }[] };
};
export type Email = {
  id: string;
  subject: string;
  status: string;
  created_at: string;
  hold_reason: string | null;
  next_attempt_at: string | null;
};

export const isReady = ({ sending, readiness }: Domain) =>
  sending &&
  readiness?.blockers.length === 0 &&
  readiness.transports.some((transport) => transport.ready);

export const usedOf = ({ usage }: SendingPolicy) => usage.reserved + usage.sent_24h;

export type NextStep = {
  title: string;
  description: string;
  label: string;
  href: string;
  attention?: boolean;
  setup?: boolean;
};

export function nextStep({
  policy,
  domains,
  writable,
}: {
  policy: SendingPolicy;
  domains: Domain[];
  writable: boolean;
}): NextStep | undefined {
  if (policy.state === 'suspended')
    return {
      title: 'Sending is paused for your organization.',
      description:
        'The people who run this Flare server paused it. Your emails wait on hold, and leave on their own once sending is allowed again.',
      label: 'See emails on hold',
      href: '/emails?status=held',
      attention: true,
    };
  if (policy.state === 'pending_review')
    return {
      title: 'Real email waits for approval.',
      description:
        'The people who run this Flare server allow each organization to send. Set up your domain in the meantime, or switch to Capture to try your code without sending.',
      label: 'Set up your domain',
      href: '/domains',
    };
  if (!domains.some(({ sending }) => sending))
    return {
      title: 'Flare needs a domain to send from.',
      description: writable
        ? 'Add a domain you own and publish its DNS records. After that, your code can send from any address on it.'
        : 'Ask an admin of your team to add one. You can follow its verification here.',
      label: writable ? 'Set up a domain' : 'Open domains',
      href: '/domains',
      setup: true,
    };
  if (!domains.some(isReady))
    return {
      title: 'No domain is ready to send.',
      description:
        'Every sending domain misses something, so emails are refused or wait on hold. Open a domain to see what is missing.',
      label: 'See what is missing',
      href: '/domains',
      attention: true,
    };
  if (usedOf(policy) >= policy.daily_limit)
    return {
      title: 'Your allowance is used up.',
      description:
        'New emails are refused, and waiting ones stay on hold, until recipients of the last 24 hours drop out of the count. That happens hour by hour.',
      label: 'See recent emails',
      href: '/emails',
      attention: true,
    };
  return undefined;
}

export const attentionStatuses = ['held', 'failed', 'bounced', 'suppressed', 'complained'];
export const needsAttention = ({ status }: Email) => attentionStatuses.includes(status);

export type Outcomes = { days: string[]; sent: number[]; delivered: number[]; lost: number[] };
export function weekOf(rows: Volume[], now: Date): Outcomes {
  const today = localToday(now);
  const days = Array.from({ length: 7 }, (_, index) => addDays(today, index - 6));
  const sum = (read: (row: Volume) => number) =>
    days.map((day) =>
      rows
        .filter(({ period }) => period.slice(0, 10) === day)
        .reduce((total, row) => total + read(row), 0),
    );
  return {
    days,
    sent: sum(({ sent }) => sent),
    delivered: sum(({ delivered }) => delivered),
    lost: sum(({ bounced, failed, suppressed }) => bounced + failed + suppressed),
  };
}

export type FirstStep = {
  title: string;
  description: string;
  action?: string;
  href?: string;
  done: boolean;
};
export function firstSteps({ keys, domains }: { keys: number; domains: Domain[] }): FirstStep[] {
  const pending = domains.find(({ status }) => status !== 'verified');
  const verified = domains.some(({ status }) => status === 'verified');
  return [
    {
      title: 'Create an API key',
      description: 'Your code signs in with it. Flare shows it once, so keep it.',
      action: 'Create key',
      href: '/api-keys?create=1',
      done: keys > 0,
    },
    {
      title: 'Verify your domain',
      description:
        pending && !verified
          ? `${pending.name} is waiting for its DNS records.`
          : 'Send from your own address.',
      action: pending ? 'Finish setup' : 'Add domain',
      href: pending ? `/domains/${pending.id}` : '/domains',
      done: verified,
    },
    {
      title: 'Send your first email',
      description: 'Run the code below. This page notices the email within seconds.',
      done: false,
    },
  ];
}

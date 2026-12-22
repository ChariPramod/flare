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
  emails,
  writable,
  production,
}: {
  policy: SendingPolicy;
  domains: Domain[];
  emails: Email[];
  writable: boolean;
  production: boolean;
}): NextStep {
  const builds = writable && !production;
  if (policy.state === 'suspended')
    return {
      title: 'Sending is paused. Review what needs attention.',
      description:
        'A platform operator must review the suspension before real outbound sending can resume. Check held messages for the reason.',
      label: 'Review held emails',
      href: '/emails',
      attention: true,
    };
  if (policy.state === 'pending_review')
    return {
      title: 'Get ready for your first real send.',
      description: `Real outbound sending needs operator approval. You can review your domains and ${
        builds ? 'build' : 'explore'
      } notification workflows while that review is pending.`,
      label: 'Review sender setup',
      href: '/domains',
    };
  if (!domains.some(({ sending }) => sending))
    return {
      title: 'Give your notifications a sending domain.',
      description: writable
        ? 'Add a domain, verify ownership and review the transport checks before sending email.'
        : 'Ask a workspace administrator to add a sending domain. You can follow its verification here.',
      label: writable ? 'Set up a domain' : 'Review domains',
      href: '/domains',
      setup: true,
    };
  if (!domains.some(isReady))
    return {
      title: 'Your sender setup needs a closer look.',
      description:
        'No sending domain currently passes the checks for this environment. Open a domain to see which evidence or configuration is missing.',
      label: 'Review sender checks',
      href: '/domains',
      attention: true,
    };
  if (usedOf(policy) >= policy.daily_limit)
    return {
      title: 'Your recipient allowance is fully allocated.',
      description:
        'Used and reserved recipients share the organization allowance. Review pending messages before submitting more email.',
      label: 'Review email activity',
      href: '/emails',
      attention: true,
    };
  if (emails.some(needsAttention))
    return {
      title: 'A few messages need your attention.',
      description:
        'Held and failed emails retain their delivery details. Review the outcome before considering another send.',
      label: 'Review email activity',
      href: '/emails',
      attention: true,
    };
  return {
    title: 'Follow your next notification from start to finish.',
    description:
      'Open a workflow, follow its activity and check the subscriber’s Inbox. Email provider acceptance is separate from recipient delivery.',
    label: builds ? 'Build a workflow' : 'Explore workflows',
    href: '/workflows',
  };
}

export const needsAttention = ({ status }: Email) => status === 'held' || status === 'failed';

export type FirstStep = {
  title: string;
  description: string;
  action: string;
  href: string;
  done: boolean;
};
export function firstSteps({
  keys,
  domains,
  sent,
}: {
  keys: number;
  domains: Domain[];
  sent: boolean;
}): FirstStep[] {
  const pending = domains.find(({ status }) => status !== 'verified');
  const verified = domains.some(({ status }) => status === 'verified');
  return [
    {
      title: 'Create an API key',
      description: 'Your code signs in to Flare with it.',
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
      description: 'From here, or from your code with the sample below.',
      action: 'Send email',
      href: '/emails',
      done: sent,
    },
  ];
}

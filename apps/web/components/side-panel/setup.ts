import type { HomeDomain } from '../../lib/campaign-home';

export type SetupFacts = {
  keys: number;
  testEmails: number;
  contacts: number;
  domains: Pick<HomeDomain, 'id' | 'status'>[];
};
export type SetupStep = {
  id: 'key' | 'test' | 'contacts' | 'domain';
  text: string;
  action: string;
  href: string;
  glow: 'sage' | 'amber';
  done: boolean;
};
export type Setup = { done: number; total: number; next: SetupStep };

export function setupSteps({ keys, testEmails, contacts, domains }: SetupFacts): SetupStep[] {
  const pending = domains.find((domain) => domain.status !== 'verified');
  return [
    {
      id: 'key',
      text: 'Create an API key to send from your own code.',
      action: 'Create key',
      href: '/api-keys?create=1',
      glow: 'sage',
      done: keys > 0,
    },
    {
      id: 'test',
      text: 'Send a test email and see it land in your test inbox.',
      action: 'Send test',
      href: '/emails',
      glow: 'amber',
      done: testEmails > 0,
    },
    {
      id: 'contacts',
      text: 'Import your contacts to plan your first campaign.',
      action: 'Import contacts',
      href: '/audience/contacts?import=1',
      glow: 'sage',
      done: contacts > 0,
    },
    {
      id: 'domain',
      text: 'Verify your domain to send from your own address.',
      action: 'Verify domain',
      href: pending ? `/domains/${pending.id}` : '/domains',
      glow: 'sage',
      done: domains.some((domain) => domain.status === 'verified'),
    },
  ];
}

export function setupOf(facts: SetupFacts): Setup | null {
  const steps = setupSteps(facts);
  const next = steps.find((step) => !step.done);
  return next
    ? { done: steps.filter((step) => step.done).length, total: steps.length, next }
    : null;
}

export type SetupReply = SetupStep['id'] | 'finished';
export const setupKey = (userId: string, environmentId: string) =>
  `flare-setup:${userId}:${environmentId}`;
export function savedSetupReply(key: string): SetupReply | null {
  try {
    return localStorage.getItem(key) as SetupReply | null;
  } catch {
    return null;
  }
}
export function saveSetupReply(key: string, reply: SetupReply) {
  try {
    localStorage.setItem(key, reply);
  } catch {
    return;
  }
}

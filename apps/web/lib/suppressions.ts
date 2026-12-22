export type Suppression = {
  id: string;
  email: string;
  origin: 'bounce' | 'complaint' | 'manual';
  source_id: string | null;
  created_at: string;
  reason: string;
  protected: boolean;
};
type Reason = { name: string; tone: 'red' | 'amber' | 'neutral' };

const reasons: Record<string, Reason> = {
  hard_bounce: { name: 'Hard bounce', tone: 'red' },
  soft_bounce: { name: 'Repeated soft bounce', tone: 'amber' },
  unknown_bounce: { name: 'Bounced', tone: 'red' },
  complaint: { name: 'Marked as spam', tone: 'red' },
  manual: { name: 'Added by hand', tone: 'neutral' },
};

export function suppressionReason(reason: string): Reason {
  const text = reason.replaceAll('_', ' ');
  return reasons[reason] ?? { name: text.charAt(0).toUpperCase() + text.slice(1), tone: 'neutral' };
}

export function suppressionOrigin(reason: string) {
  if (reason.includes('bounce')) return 'bounce';
  if (reason.startsWith('compla')) return 'complaint';
  return reason === 'manual' ? 'manual' : '';
}

type Story = { why: string; removing: string };
const bounced =
  'Flare sends to it again. If the address still does not work, it bounces again and comes back here, and every bounce makes mailbox providers trust your domain less.';
const stories: Record<string, Story> = {
  hard_bounce: {
    why: 'The recipient’s server said that it cannot deliver to this address, most often because the address does not exist.',
    removing: bounced,
  },
  soft_bounce: {
    why: 'Three emails to this address bounced within seven days. The mailbox may be full, or its server may be down.',
    removing: bounced,
  },
  unknown_bounce: {
    why: 'An email to this address bounced, and the recipient’s server gave no clear reason.',
    removing: bounced,
  },
  complaint: {
    why: 'This person marked one of your emails as spam. Mailbox providers count these reports against your domain.',
    removing:
      'Flare sends to this person again. Do it only if they asked you to: a second report hurts all your email.',
  },
  manual: {
    why: 'Someone in your organization put this address here, by hand, from a file or with the API.',
    removing: 'Flare sends to this person again. Do it only when they expect your email.',
  },
};

export function suppressionStory(reason: string): Story {
  const origin = suppressionOrigin(reason);
  return (
    stories[reason] ??
    stories[origin === 'bounce' ? 'unknown_bounce' : origin === 'complaint' ? origin : 'manual']!
  );
}

export const suppressionHref = (address: string) =>
  `/suppressions?${new URLSearchParams({ address })}`;

const batch = 100;
type Call = <T>(path: string, method: string, body: unknown) => Promise<T>;
const batches = <Item>(items: Item[]) =>
  Array.from({ length: Math.ceil(items.length / batch) }, (_, index) =>
    items.slice(index * batch, (index + 1) * batch),
  );

export async function addSuppressions(emails: string[], call: Call) {
  for (const part of batches(emails))
    await call('platform/suppressions/batch/add', 'POST', { emails: part });
}

export async function removeSuppressions(ids: string[], call: Call) {
  const refused: string[] = [];
  for (const part of batches(ids)) {
    const { errors = [] } = await call<{ errors?: { message: string }[] }>(
      'platform/suppressions/batch/remove',
      'POST',
      { ids: part },
    );
    refused.push(...errors.map(({ message }) => message));
  }
  return { removed: ids.length - refused.length, refused: [...new Set(refused)] };
}

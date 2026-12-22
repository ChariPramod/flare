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

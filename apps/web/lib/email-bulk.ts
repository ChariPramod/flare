export type EmailBulkKind = 'cancel' | 'resend';
export type EmailFilter = Record<string, string>;
export type EmailBulkWork = { kind: EmailBulkKind; ids: string[]; filter?: EmailFilter };
export type EmailBulkTotals = { done: number; reached: number; refused: Map<string, number> };
type Answer = { has_more: boolean; data: { id: string; error?: { message: string } }[] };
type Call = <T>(path: string, method: string, body: unknown, key?: string) => Promise<T>;

export const emails = (count: number) =>
  `${count.toLocaleString('en')} ${count === 1 ? 'email' : 'emails'}`;

const steps = { cancel: 1000, resend: 100 };

export async function countEmails(kind: EmailBulkKind, filter: EmailFilter, call: Call) {
  const { matched } = await call<{ matched: number }>(`platform/emails/${kind}`, 'POST', {
    filter,
    dry_run: true,
  });
  return matched;
}

export function createEmailBulk({ kind, ids, filter }: EmailBulkWork, call: Call) {
  const totals: EmailBulkTotals = { done: 0, reached: 0, refused: new Map() };
  let after: string | undefined;
  let key = crypto.randomUUID();
  let left = true;
  return async function run(onReached: (count: number) => void) {
    while (left) {
      let answer: Answer;
      try {
        answer = await call<Answer>(
          `platform/emails/${kind}`,
          'POST',
          filter ? { filter, limit: steps[kind], ...(after && { after }) } : { ids },
          key,
        );
      } catch (error) {
        if (!totals.reached) throw error;
        const reason = error instanceof Error ? error.message : 'The connection was lost.';
        throw new Error(
          `Stopped after ${emails(totals.reached)}. ${reason} Press the button again to finish the rest.`,
        );
      }
      for (const { error } of answer.data) {
        if (error) totals.refused.set(error.message, (totals.refused.get(error.message) ?? 0) + 1);
        else totals.done += 1;
      }
      totals.reached += answer.data.length;
      onReached(totals.reached);
      after = answer.data.at(-1)?.id;
      key = crypto.randomUUID();
      left = Boolean(filter && answer.has_more && after);
    }
    return totals;
  };
}

export function refusedText({ refused }: EmailBulkTotals) {
  return [...refused]
    .map(([reason, count]) => (count === 1 ? reason : `${reason} (${emails(count)})`))
    .join(' ');
}

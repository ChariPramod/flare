import { people } from './contacts';

export type BulkKind = 'add_to_segment' | 'remove_from_segment' | 'unsubscribe' | 'delete';
export type BulkFilter = Record<string, string>;
export type BulkWork = {
  kind: BulkKind;
  ids: string[];
  filter?: BulkFilter;
  segment_id?: string;
};
type Answer = { changed: number; has_more: boolean; data: { id: string; error?: unknown }[] };
type Call = <T>(path: string, method: string, body: unknown) => Promise<T>;

const step = 500;

export async function runBulk(
  { kind, ids, filter, segment_id }: BulkWork,
  call: Call,
  onReached: (count: number) => void,
) {
  const total = { changed: 0, failed: 0, reached: 0 };
  let after: string | undefined;
  do {
    let answer: Answer;
    try {
      answer = await call<Answer>('platform/contacts/bulk', 'POST', {
        action: kind,
        ...(segment_id && { segment_id }),
        ...(filter ? { filter, limit: step, ...(after && { after }) } : { ids }),
      });
    } catch (error) {
      if (!total.reached) throw error;
      const reason = error instanceof Error ? error.message : 'The connection was lost.';
      throw new Error(
        `Stopped after ${people(total.reached)}. ${reason} Press the button again to finish the rest.`,
      );
    }
    total.changed += answer.changed;
    total.failed += answer.data.filter(({ error }) => error).length;
    total.reached += answer.data.length;
    onReached(total.reached);
    after = answer.has_more ? answer.data.at(-1)?.id : undefined;
  } while (after);
  return total;
}

import { api } from '../../lib/api';
import { batchSize } from '../../lib/subscriber-rows';
import type { Refused } from './refused-rows';

export type MemberRow = {
  subscriber_id: string;
  action: 'add' | 'remove';
  context?: Record<string, unknown>;
  condition?: unknown;
};
type Answer = {
  data: {
    index: number;
    subscriber_id: string | null;
    status: 'added' | 'updated' | 'removed' | 'failed';
    error?: { message: string; hint?: string };
  }[];
};

export async function changeMembers(topic: string, rows: MemberRow[], call: typeof api = api) {
  const refused: Refused[] = [];
  const done = { added: 0, updated: 0, removed: 0 };
  for (let start = 0; start < rows.length; start += batchSize) {
    const answer = await call<Answer>(
      `platform/topics/${encodeURIComponent(topic)}/subscribers/batch`,
      'POST',
      { subscribers: rows.slice(start, start + batchSize) },
      crypto.randomUUID(),
    );
    for (const { index, subscriber_id, status, error } of answer.data)
      if (status === 'failed')
        refused.push({
          id: subscriber_id ?? rows[start + index]!.subscriber_id,
          message: error?.message ?? 'This row was refused.',
        });
      else done[status]++;
  }
  return { ...done, refused };
}

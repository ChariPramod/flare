import { expect, it, vi } from 'vitest';
import type { api } from '../../lib/api';
import { changeMembers } from './change-members';

it('sends at most 500 rows at once and collects the refused ones', async () => {
  const sizes: number[] = [];
  const keys = new Set<string>();
  const call = vi.fn(
    async (_path: string, _method: string, body: { subscribers: unknown[] }, key: string) => {
      sizes.push(body.subscribers.length);
      keys.add(key);
      return {
        data: body.subscribers.map((_, index) =>
          index
            ? { index, subscriber_id: 'someone', status: index % 2 ? 'added' : 'updated' }
            : {
                index,
                subscriber_id: null,
                status: 'failed',
                error: { message: 'There is no subscriber `x`.' },
              },
        ),
      };
    },
  );
  const rows = Array.from({ length: 501 }, (_, index) => ({
    subscriber_id: `person-${index}`,
    action: 'add' as const,
  }));
  const answer = await changeMembers('release notes', rows, call as unknown as typeof api);
  expect(call.mock.calls[0]![0]).toBe('platform/topics/release%20notes/subscribers/batch');
  expect(sizes).toEqual([500, 1]);
  expect(keys.size).toBe(2);
  expect(answer).toEqual({
    added: 250,
    updated: 249,
    removed: 0,
    refused: [
      { id: 'person-0', message: 'There is no subscriber `x`.' },
      { id: 'person-500', message: 'There is no subscriber `x`.' },
    ],
  });
});

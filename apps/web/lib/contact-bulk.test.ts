import { expect, it, vi } from 'vitest';
import { runBulk } from './contact-bulk';

const rows = (...ids: string[]) => ids.map((id) => ({ id, changed: true }));

it('walks through everyone who matches, page after page', async () => {
  const call = vi
    .fn()
    .mockResolvedValueOnce({ changed: 2, has_more: true, data: rows('a', 'b') })
    .mockResolvedValueOnce({
      changed: 0,
      has_more: false,
      data: [{ id: 'c', error: { name: 'not_found' } }],
    });
  const reached: number[] = [];
  const filter = { status: 'subscribed', created_before: '2026-12-22T00:00:00.000Z' };
  await expect(
    runBulk({ kind: 'unsubscribe', ids: [], filter }, call, (count) => reached.push(count)),
  ).resolves.toEqual({ changed: 2, failed: 1, reached: 3 });
  expect(reached).toEqual([2, 3]);
  expect(call.mock.calls.map(([, , body]) => body)).toEqual([
    { action: 'unsubscribe', filter, limit: 500 },
    { action: 'unsubscribe', filter, limit: 500, after: 'b' },
  ]);
});

it('sends chosen people as ids, with the list they join', async () => {
  const call = vi.fn().mockResolvedValue({ changed: 1, has_more: false, data: rows('a') });
  await runBulk({ kind: 'add_to_segment', ids: ['a'], segment_id: 'l1' }, call, () => {});
  expect(call).toHaveBeenCalledExactlyOnceWith('platform/contacts/bulk', 'POST', {
    action: 'add_to_segment',
    segment_id: 'l1',
    ids: ['a'],
  });
});

it('says how far it came when the work breaks off', async () => {
  const call = vi
    .fn()
    .mockResolvedValueOnce({ changed: 2, has_more: true, data: rows('a', 'b') })
    .mockRejectedValueOnce(new Error('Flare is not reachable.'));
  await expect(
    runBulk({ kind: 'delete', ids: [], filter: { status: 'blocked' } }, call, () => {}),
  ).rejects.toThrow(
    'Stopped after 2 people. Flare is not reachable. Press the button again to finish the rest.',
  );
});

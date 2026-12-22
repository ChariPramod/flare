import { expect, it, vi } from 'vitest';
import { countEmails, createEmailBulk, refusedText } from './email-bulk';

const mail = (id: string, message?: string) => ({ id, ...(message && { error: { message } }) });

it('sends the chosen emails in one request and groups what was refused', async () => {
  const call = vi.fn().mockResolvedValue({
    has_more: false,
    data: [mail('a'), mail('b', 'Already sent.'), mail('c', 'Already sent.')],
  });
  const totals = await createEmailBulk({ kind: 'cancel', ids: ['a', 'b', 'c'] }, call)(vi.fn());
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0]).toMatchObject([
    'platform/emails/cancel',
    'POST',
    { ids: ['a', 'b', 'c'] },
    expect.any(String),
  ]);
  expect(totals.done).toBe(1);
  expect(refusedText(totals)).toBe('Already sent. (2 emails)');
});

it('walks a filter batch by batch and continues where it stopped', async () => {
  const call = vi
    .fn()
    .mockResolvedValueOnce({ has_more: true, data: [mail('a')] })
    .mockRejectedValueOnce(new Error('The API is unavailable.'))
    .mockResolvedValueOnce({ has_more: false, data: [mail('b')] });
  const reached = vi.fn();
  const run = createEmailBulk({ kind: 'resend', ids: [], filter: { status: 'bounced' } }, call);
  await expect(run(reached)).rejects.toThrow('Stopped after 1 email. The API is unavailable.');
  expect((await run(reached)).done).toBe(2);
  expect(call.mock.calls.map(([, , body]) => body)).toEqual([
    { filter: { status: 'bounced' }, limit: 100 },
    { filter: { status: 'bounced' }, limit: 100, after: 'a' },
    { filter: { status: 'bounced' }, limit: 100, after: 'a' },
  ]);
  expect(call.mock.calls[1]![3]).toBe(call.mock.calls[2]![3]);
  expect(call.mock.calls[0]![3]).not.toBe(call.mock.calls[1]![3]);
  expect(reached.mock.calls).toEqual([[1], [2]]);
});

it('counts before it changes anything', async () => {
  const call = vi.fn().mockResolvedValue({ matched: 12 });
  expect(await countEmails('cancel', { q: 'order' }, call)).toBe(12);
  expect(call.mock.calls[0]![2]).toEqual({ filter: { q: 'order' }, dry_run: true });
});

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackAction } from './use-action';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const after =
  (length: number, fail = false) =>
  () =>
    new Promise<void>((resolve, reject) => {
      setTimeout(() => (fail ? reject(new Error('no')) : resolve()), length);
    });

async function timed(work: () => unknown) {
  const start = performance.now();
  const busy: number[] = [];
  const end = trackAction(work, () => busy.push(performance.now() - start)).then((result) => ({
    result,
    at: performance.now() - start,
  }));
  await vi.runAllTimersAsync();
  return { busy, ...(await end) };
}

test('a quick action never shows the busy state', async () => {
  expect(await timed(after(200))).toEqual({ busy: [], result: 'done', at: 200 });
});

test('a busy state that was shown stays at least 500ms', async () => {
  expect(await timed(after(350))).toEqual({ busy: [300], result: 'done', at: 800 });
});

test('a long action ends when its work ends', async () => {
  expect(await timed(after(1200))).toEqual({ busy: [300], result: 'done', at: 1200 });
});

test('a rejection and a throw both end as failed', async () => {
  expect((await timed(after(100, true))).result).toBe('failed');
  const thrown = await timed(() => {
    throw new Error('no');
  });
  expect(thrown.result).toBe('failed');
});

test('a busy state can be shown at once', async () => {
  const busy = vi.fn();
  const end = trackAction(after(50), busy, 0);
  await vi.advanceTimersByTimeAsync(0);
  expect(busy).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(499);
  await vi.runAllTimersAsync();
  expect(await end).toBe('done');
});

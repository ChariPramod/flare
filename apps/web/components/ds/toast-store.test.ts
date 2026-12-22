import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readingTime, toast, toastStore } from './toast-store';

const shown = () => toastStore.read().map(({ kind, title }) => `${kind}: ${title}`);

beforeEach(() => {
  vi.useFakeTimers();
  toast.dismiss();
});
afterEach(() => vi.useRealTimers());

describe('toast', () => {
  it('puts the newest first and dismisses one or all', () => {
    const first = toast.success('Domain verified');
    toast.info('Import started');
    toast('Campaign archived');
    expect(shown()).toEqual([
      'neutral: Campaign archived',
      'info: Import started',
      'success: Domain verified',
    ]);
    toast.dismiss(first);
    expect(shown()).toHaveLength(2);
    toast.dismiss();
    expect(shown()).toEqual([]);
  });
  it('changes the toast with the same id in place', () => {
    toast('Reconnecting', { id: 'sync' });
    toast('Another');
    toast.success('Back online', { id: 'sync' });
    expect(shown()).toEqual(['neutral: Another', 'success: Back online']);
    expect(toastStore.read()[1]!.turn).toBe(1);
  });
  it('tells its listeners until they leave', () => {
    const listener = vi.fn();
    const leave = toastStore.subscribe(listener);
    toast('One');
    leave();
    toast('Two');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('reading time', () => {
  it('follows the length of the text between 4 and 10 seconds', () => {
    expect(readingTime('success', { title: 'Saved' })).toBe(4000);
    expect(readingTime('info', { title: 'x'.repeat(80) })).toBe(6200);
    expect(readingTime('info', { title: 'x'.repeat(400) })).toBe(10_000);
  });
  it('gives an action at least 6 seconds', () => {
    const action = { label: 'Undo', onClick: () => undefined };
    expect(readingTime('neutral', { title: 'Archived', action })).toBe(6000);
  });
  it('keeps errors and anything loading', () => {
    expect(readingTime('error', { title: 'Not sent' })).toBe(Infinity);
    expect(readingTime('loading', { title: 'Saving' })).toBe(Infinity);
  });
});

describe('promise toast', () => {
  const messages = {
    loading: 'Saving',
    success: (value: number) => `Saved ${value}`,
    error: (error: unknown) => ({ title: 'Not saved', description: (error as Error).message }),
  };
  const later = (length: number, fail = false) =>
    new Promise<number>((resolve, reject) =>
      setTimeout(() => (fail ? reject(new Error('Offline')) : resolve(3)), length),
    );

  it('skips the loading step when the work is quick', async () => {
    void toast.promise(() => later(100), messages);
    await vi.advanceTimersByTimeAsync(99);
    expect(shown()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(shown()).toEqual(['success: Saved 3']);
  });
  it('keeps loading for 500ms and ends in the same toast', async () => {
    void toast.promise(later(400), messages);
    await vi.advanceTimersByTimeAsync(300);
    const { id } = toastStore.read()[0]!;
    expect(shown()).toEqual(['loading: Saving']);
    await vi.advanceTimersByTimeAsync(499);
    expect(shown()).toEqual(['loading: Saving']);
    await vi.advanceTimersByTimeAsync(1);
    expect(shown()).toEqual(['success: Saved 3']);
    expect(toastStore.read()[0]).toMatchObject({ id, turn: 1, settles: true });
  });
  it('reports a failure and passes it on', async () => {
    const work = toast.promise(later(2000, true), messages);
    const failed = expect(work).rejects.toThrow('Offline');
    await vi.advanceTimersByTimeAsync(2000);
    await failed;
    expect(toastStore.read()[0]).toMatchObject({ kind: 'error', description: 'Offline' });
  });
});

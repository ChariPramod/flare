import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDelay } from './delayed';

describe('delayed loader', () => {
  let seen: [number, boolean][];
  let started: number;
  let delay: ReturnType<typeof createDelay>;
  beforeEach(() => {
    vi.useFakeTimers();
    seen = [];
    started = performance.now();
    delay = createDelay((visible) => seen.push([performance.now() - started, visible]));
  });
  afterEach(() => vi.useRealTimers());

  const wait = (length: number) => {
    delay.set(true);
    vi.advanceTimersByTime(length);
    delay.set(false);
    vi.advanceTimersByTime(5000);
  };

  it('never shows for a 100ms wait', () => {
    wait(100);
    expect(seen).toEqual([[100, false]]);
  });
  it('shows after 300ms and stays 500ms for a 400ms wait', () => {
    wait(400);
    expect(seen).toEqual([
      [300, true],
      [800, false],
    ]);
  });
  it('leaves at once when a 2s wait is over', () => {
    wait(2000);
    expect(seen).toEqual([
      [300, true],
      [2000, false],
    ]);
  });
  it('stays on when loading starts again before it left', () => {
    delay.set(true);
    vi.advanceTimersByTime(400);
    delay.set(false);
    vi.advanceTimersByTime(100);
    delay.set(true);
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual([[300, true]]);
    delay.set(false);
    expect(seen.at(-1)).toEqual([1500, false]);
  });
  it('starts the wait again when loading stops and starts', () => {
    delay.set(true);
    vi.advanceTimersByTime(200);
    delay.set(false);
    delay.set(true);
    vi.advanceTimersByTime(299);
    expect(seen).toEqual([[200, false]]);
    vi.advanceTimersByTime(1);
    expect(seen.at(-1)).toEqual([500, true]);
  });
  it('does nothing after it is stopped', () => {
    delay.set(true);
    delay.stop();
    vi.advanceTimersByTime(5000);
    expect(seen).toEqual([]);
  });
});

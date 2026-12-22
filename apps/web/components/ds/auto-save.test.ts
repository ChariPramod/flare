import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clock, createAutoSave, type SaveReport } from './auto-save';

describe('saving as you type', () => {
  let seen: SaveReport[];
  let answers: { value: string; done: () => void; fail: () => void }[];
  const save = (value: string) =>
    new Promise<void>((resolve, reject) => {
      answers.push({ value, done: resolve, fail: () => reject(new Error('offline')) });
    });
  const states = () => seen.map(({ state }) => state);
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 21, 14, 2));
    seen = [];
    answers = [];
  });
  afterEach(() => vi.useRealTimers());

  it('writes the time with two digits', () => {
    expect(clock(new Date(2026, 0, 1, 9, 5))).toBe('09:05');
  });
  it('waits for a pause in the typing and sends the last value once', async () => {
    const auto = createAutoSave(save, (now) => seen.push(now));
    auto.change('N');
    await vi.advanceTimersByTimeAsync(400);
    auto.change('Northwind');
    await vi.advanceTimersByTimeAsync(400);
    expect(answers).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(answers.map(({ value }) => value)).toEqual(['Northwind']);
    answers[0]!.done();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([{ state: 'saving' }, { state: 'saved', time: '14:02' }]);
  });
  it('never runs two saves at once and ends on the newest value', async () => {
    const auto = createAutoSave(save, (now) => seen.push(now));
    auto.change('one');
    await vi.advanceTimersByTimeAsync(600);
    auto.change('two');
    await vi.advanceTimersByTimeAsync(600);
    expect(answers).toHaveLength(1);
    answers[0]!.done();
    await vi.advanceTimersByTimeAsync(0);
    expect(answers.map(({ value }) => value)).toEqual(['one', 'two']);
    expect(states()).toEqual(['saving', 'saving']);
    answers[1]!.done();
    await vi.advanceTimersByTimeAsync(0);
    expect(states().at(-1)).toBe('saved');
  });
  it('keeps "saving" while a newer value still waits for its pause', async () => {
    const auto = createAutoSave(save, (now) => seen.push(now));
    auto.change('one');
    await vi.advanceTimersByTimeAsync(600);
    auto.change('two');
    answers[0]!.done();
    await vi.advanceTimersByTimeAsync(0);
    expect(states()).toEqual(['saving']);
    await vi.advanceTimersByTimeAsync(600);
    expect(answers).toHaveLength(2);
  });
  it('keeps what was typed after a failure and sends it again', async () => {
    const auto = createAutoSave(save, (now) => seen.push(now));
    auto.change('Northwind');
    await vi.advanceTimersByTimeAsync(600);
    answers[0]!.fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(states()).toEqual(['saving', 'failed']);
    void auto.flush();
    expect(answers.map(({ value }) => value)).toEqual(['Northwind', 'Northwind']);
    answers[1]!.done();
    await vi.advanceTimersByTimeAsync(0);
    expect(states().at(-1)).toBe('saved');
  });
  it('sends a waiting value at once when the page is left', () => {
    const auto = createAutoSave(save, (now) => seen.push(now));
    auto.change('Northwind');
    void auto.flush();
    expect(answers).toHaveLength(1);
  });
  it('sends nothing when there is nothing to save', () => {
    void createAutoSave(save, (now) => seen.push(now)).flush();
    expect(answers).toHaveLength(0);
    expect(seen).toHaveLength(0);
  });
});

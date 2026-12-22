export type History<T> = { past: T[]; future: T[]; tag: string; at: number };

const limit = 100;
const pause = 1000;

export const emptyHistory = <T>(): History<T> => ({ past: [], future: [], tag: '', at: 0 });

export function record<T>(history: History<T>, current: T, tag: string, now: number): History<T> {
  if (tag && tag === history.tag && now - history.at < pause && history.past.length)
    return { ...history, future: [], at: now };
  return { past: [...history.past, current].slice(-limit), future: [], tag, at: now };
}

export function undo<T>(history: History<T>, current: T) {
  if (!history.past.length) return null;
  return {
    value: history.past.at(-1)!,
    history: {
      past: history.past.slice(0, -1),
      future: [current, ...history.future],
      tag: '',
      at: 0,
    },
  };
}

export function redo<T>(history: History<T>, current: T) {
  if (!history.future.length) return null;
  return {
    value: history.future[0]!,
    history: { past: [...history.past, current], future: history.future.slice(1), tag: '', at: 0 },
  };
}

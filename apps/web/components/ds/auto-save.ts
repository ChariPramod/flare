export type SaveState = 'idle' | 'saving' | 'saved' | 'failed';
export type SaveReport = { state: SaveState; time?: string };

export const clock = (date: Date) =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

export function createAutoSave<T>(
  save: (value: T) => unknown,
  report: (now: SaveReport) => void,
  wait = 600,
) {
  let next: { value: T } | undefined;
  let due = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const send = async () => {
    if (running || !due || !next) return;
    clearTimeout(timer);
    const current = next;
    next = undefined;
    due = false;
    running = true;
    report({ state: 'saving' });
    let failed = false;
    try {
      await save(current.value);
    } catch {
      failed = true;
    }
    running = false;
    if (next) return send();
    if (failed) next = current;
    report(failed ? { state: 'failed' } : { state: 'saved', time: clock(new Date()) });
  };
  const flush = () => {
    due = true;
    return send();
  };
  return {
    change(value: T) {
      next = { value };
      due = false;
      clearTimeout(timer);
      timer = setTimeout(flush, wait);
    },
    flush,
  };
}

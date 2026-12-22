import { createDelay } from './delayed';

export type ToastKind = 'neutral' | 'success' | 'error' | 'info' | 'loading';
export type ToastAction = { label: string; onClick: () => void };
export type ToastContent = { title: string; description?: string; action?: ToastAction };
export type ToastMessage = string | ToastContent;
export type ToastOptions = Omit<ToastContent, 'title'> & { id?: string; duration?: number };
export type ToastRecord = ToastContent & {
  id: string;
  kind: ToastKind;
  duration: number;
  turn: number;
  settles: boolean;
};

export function readingTime(kind: ToastKind, { title, description, action }: ToastContent) {
  if (kind === 'loading' || kind === 'error') return Infinity;
  const length = 1800 + 55 * (title.length + (description?.length ?? 0));
  return Math.min(10_000, Math.max(action ? 6000 : 4000, length));
}

let toasts: ToastRecord[] = [];
let count = 0;
const listeners = new Set<() => void>();

function publish(next: ToastRecord[]) {
  toasts = next;
  for (const listener of listeners) listener();
}

export const toastStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  read: () => toasts,
};

function show(
  kind: ToastKind,
  title: string,
  { id = `toast-${++count}`, duration, ...content }: ToastOptions = {},
) {
  const before = toasts.find((item) => item.id === id);
  const record: ToastRecord = {
    ...content,
    id,
    kind,
    title,
    duration: duration ?? readingTime(kind, { title, ...content }),
    turn: before ? before.turn + 1 : 0,
    settles: kind === 'loading' || (before?.settles ?? false),
  };
  publish(before ? toasts.map((item) => (item === before ? record : item)) : [record, ...toasts]);
  return id;
}

type Told<T> = ToastMessage | ((value: T) => ToastMessage);
const tell = <T>(message: Told<T>, value: T) => {
  const told = typeof message === 'function' ? message(value) : message;
  return typeof told === 'string' ? { title: told } : told;
};

function settle<T>(
  work: Promise<T> | (() => Promise<T>),
  messages: { loading: ToastMessage; success: Told<T>; error: Told<unknown> },
) {
  const id = `toast-${++count}`;
  let result: { kind: ToastKind; content: ToastContent } = {
    kind: 'loading',
    content: tell(messages.loading, undefined),
  };
  const delay = createDelay(() => {
    const { title, ...content } = result.content;
    show(result.kind, title, { ...content, id });
  });
  delay.set(true);
  const finish = (kind: ToastKind, content: ToastContent) => {
    result = { kind, content };
    delay.set(false);
  };
  const promise = typeof work === 'function' ? work() : work;
  promise.then(
    (value) => finish('success', tell(messages.success, value)),
    (error: unknown) => finish('error', tell(messages.error, error)),
  );
  return promise;
}

export const toast = Object.assign(
  (title: string, options?: ToastOptions) => show('neutral', title, options),
  {
    success: (title: string, options?: ToastOptions) => show('success', title, options),
    error: (title: string, options?: ToastOptions) => show('error', title, options),
    info: (title: string, options?: ToastOptions) => show('info', title, options),
    promise: settle,
    dismiss(id?: string) {
      publish(id === undefined ? [] : toasts.filter((item) => item.id !== id));
    },
  },
);

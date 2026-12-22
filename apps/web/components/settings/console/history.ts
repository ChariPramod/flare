import type { Method } from './openapi';

export type PastRequest = {
  id: string;
  environment: string;
  method: Method;
  address: string;
  body?: string;
  status: number;
  milliseconds: number;
  at: string;
};

const most = 20;
const longestBody = 20_000;
export const hidden = '[not kept]';
const secret =
  /secret|password|passwd|token|credential|authorization|api_?key|private_?key|^code$/i;

function withoutSecrets(value: unknown, name = ''): unknown {
  if (typeof value === 'string' && secret.test(name)) return hidden;
  if (typeof value === 'string' && /\b(fl|re|whsec)_[A-Za-z0-9]{8,}/.test(value)) return hidden;
  if (Array.isArray(value)) return value.map((one) => withoutSecrets(one, name));
  if (value && typeof value === 'object')
    return secret.test(name)
      ? hidden
      : Object.fromEntries(
          Object.entries(value).map(([key, one]) => [key, withoutSecrets(one, key)]),
        );
  return value;
}

export function keptBody(body: string | undefined) {
  if (!body?.trim()) return undefined;
  try {
    const kept = JSON.stringify(withoutSecrets(JSON.parse(body)), null, 2);
    return kept.length > longestBody ? undefined : kept;
  } catch {
    return undefined;
  }
}

const keyOf = (userId: string) => `flare-console:${userId}`;
const changed = 'flare:console-history';
const nothing: PastRequest[] = [];
let read = { raw: '', items: nothing };

export function readHistory(userId: string): PastRequest[] {
  let raw = '';
  try {
    raw = localStorage.getItem(keyOf(userId)) ?? '';
  } catch {
    return nothing;
  }
  if (raw === read.raw) return read.items;
  try {
    const items: unknown = raw ? JSON.parse(raw) : [];
    read = { raw, items: Array.isArray(items) ? (items as PastRequest[]) : nothing };
  } catch {
    read = { raw, items: nothing };
  }
  return read.items;
}

function write(userId: string, items: PastRequest[]) {
  try {
    if (items.length) localStorage.setItem(keyOf(userId), JSON.stringify(items));
    else localStorage.removeItem(keyOf(userId));
  } catch {
    return;
  }
  window.dispatchEvent(new Event(changed));
}

export function keepRequest(userId: string, request: Omit<PastRequest, 'id'>) {
  const kept = { ...request, id: crypto.randomUUID(), body: keptBody(request.body) };
  const others = readHistory(userId).filter(
    (past) =>
      past.environment !== kept.environment ||
      past.method !== kept.method ||
      past.address !== kept.address ||
      past.body !== kept.body,
  );
  write(userId, [kept, ...others].slice(0, most));
}

export function forgetRequests(userId: string, environment: string) {
  write(
    userId,
    readHistory(userId).filter((past) => past.environment !== environment),
  );
}

export function watchHistory(notify: () => void) {
  window.addEventListener(changed, notify);
  window.addEventListener('storage', notify);
  return () => {
    window.removeEventListener(changed, notify);
    window.removeEventListener('storage', notify);
  };
}

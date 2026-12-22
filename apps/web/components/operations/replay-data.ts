type Json = unknown;

export const canReplay = ({ endpoint, status }: { endpoint: string; status: number }) =>
  status >= 400 && !endpoint.startsWith('/v1/') && !endpoint.startsWith('/logs');

export const inAddress = (name: string) => name === 'path' || /^query(\.|$)/.test(name);

export function readPart(body: Json, name: string): Json {
  if (name === 'body') return body;
  return name
    .split('.')
    .reduce<Json>((value, key) => (value as Record<string, Json> | undefined)?.[key], body);
}

export function lengthOf(marker: Json) {
  const [, count] = /^\[NOT STORED: (\d+) characters?\]$/.exec(String(marker)) ?? [];
  return count === undefined ? undefined : Number(count);
}

const hidden = /\[NOT STORED|\[REDACTED\]|\[TRUNCATED\]/;
export function withPlaceholders(value: Json, name = 'body'): Json {
  if (Array.isArray(value)) return value.map((item) => withPlaceholders(item, name));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, withPlaceholders(item, key)]),
    );
  return typeof value === 'string' && hidden.test(value) ? `<${name}>` : value;
}

export const keyIn = (curl: string) => /'Idempotency-Key: ([^']+)'/.exec(curl)?.[1];

export function fillBody(stored: Json, given: Record<string, string>): Json {
  if ('body' in given) {
    try {
      return JSON.parse(given.body!);
    } catch {
      return given.body;
    }
  }
  const body = structuredClone(stored) as Record<string, Json>;
  const changed = new Set<string>();
  for (const [name, value] of Object.entries(given)) {
    const keys = name.split('.');
    const last = keys.pop()!;
    changed.add(keys[0] ?? last);
    const place = keys.length ? readPart(body, keys.join('.')) : body;
    (place as Record<string, Json>)[last] = value;
  }
  return Object.fromEntries([...changed].map((name) => [name, body[name]]));
}

export function readChanges(text: string): Record<string, Json> | null {
  if (!text.trim()) return {};
  try {
    const value: Json = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, Json>)
      : null;
  } catch {
    return null;
  }
}

export const logIn = (message: string) => /`([0-9a-f-]{36})`/.exec(message)?.[1];

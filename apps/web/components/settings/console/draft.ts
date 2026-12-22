import { matchOperation, unlistedOperation, type Operation } from './openapi';

export type Draft = {
  operation?: Operation;
  values: Record<string, string>;
  body: string;
  unknown?: string;
};

export type Letter = { from?: string; to: string };

export function personal(example: string, { from, to }: Letter) {
  if (!from) return example;
  try {
    const body = JSON.parse(example) as Record<string, unknown>;
    if (typeof body.from !== 'string') return example;
    return JSON.stringify({ ...body, from, ...('to' in body && { to: [to] }) }, null, 2);
  } catch {
    return example;
  }
}

const start = { method: 'GET', path: '/emails?limit=5' };

function pretty(body: string) {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

export function draftFrom(
  operations: Operation[],
  asked: { method?: string | null; path?: string | null; body?: string | null },
): Draft {
  const method = asked.path ? (asked.method ?? 'GET') : start.method;
  const path = asked.path || start.path;
  const found =
    matchOperation(operations, method, path) ??
    unlistedOperation(method, path, Boolean(asked.body));
  if (!found) return { values: {}, body: '', unknown: `${method.toUpperCase()} ${path}` };
  return {
    ...found,
    body: asked.body ? pretty(asked.body) : (found.operation.body?.example ?? ''),
  };
}

export function parseBody(text: string): { value?: unknown; wrong?: string } {
  if (!text.trim()) return {};
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return { wrong: 'This is not valid JSON yet, so it cannot be sent.' };
  }
}

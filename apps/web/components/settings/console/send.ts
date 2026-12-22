import { notifyAuthenticationRequired, ApiError } from '../../../lib/api';
import { proxied, type Method } from './openapi';

export type Answer = {
  status: number;
  milliseconds: number;
  bytes: number;
  headers: [string, string][];
  type: string;
  text: string;
  file?: Blob;
  logId?: string;
};

const readable = [
  'x-request-id',
  'ratelimit-limit',
  'ratelimit-remaining',
  'ratelimit-reset',
  'retry-after',
  'traceparent',
  'content-type',
];

export async function sendRequest(
  {
    method,
    address,
    body,
    idempotencyKey,
  }: { method: Method; address: string; body?: string; idempotencyKey?: string },
  signal: AbortSignal,
): Promise<Answer> {
  const started = performance.now();
  const response = await fetch(`/api/${proxied(address)}`, {
    method,
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal,
    headers: {
      'Content-Type': 'application/json',
      ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
    },
    ...(body !== undefined && { body }),
  });
  const content = await response.blob();
  const milliseconds = Math.round(performance.now() - started);
  if (response.status === 401) notifyAuthenticationRequired(new ApiError('', 401));
  const type = (response.headers.get('content-type') ?? '').split(';')[0]!;
  const words = !type || /json|text|xml|html|csv|javascript/.test(type);
  const text = words ? await content.text() : '';
  const reads = method === 'GET' && /^\/logs(\/|\?|$)/.test(address);
  return {
    status: response.status,
    milliseconds,
    bytes: content.size,
    headers: readable.flatMap((name) => {
      const value = response.headers.get(name);
      return value ? [[name, value] as [string, string]] : [];
    }),
    type,
    text: /json/.test(type) ? pretty(text) : text,
    file: words ? undefined : content,
    logId: reads ? undefined : (response.headers.get('x-request-id') ?? undefined),
  };
}

function pretty(text: string) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

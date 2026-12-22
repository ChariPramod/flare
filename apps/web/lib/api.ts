'use client';
import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { ApiError, browserTransfer, responseJson } from './browser-transfers';
export { ApiError } from './browser-transfers';
export const AUTHENTICATION_REQUIRED = 'flare:authentication-required';
/** Ask the shell to verify the session; a service rejection alone does not sign the user out. */
export function notifyAuthenticationRequired(error: unknown) {
  if (
    typeof window !== 'undefined' &&
    error &&
    typeof error === 'object' &&
    'status' in error &&
    error.status === 401
  )
    window.dispatchEvent(new Event(AUTHENTICATION_REQUIRED));
}
export async function api<T = Record<string, unknown>>(
  path: string,
  method = 'GET',
  body?: unknown,
  key?: string,
  signal?: AbortSignal,
): Promise<T> {
  return apiSerialized<T>(
    path,
    method,
    body === undefined ? undefined : JSON.stringify(body),
    key,
    signal,
  );
}
async function apiSerialized<T>(
  path: string,
  method: string,
  serializedBody?: string,
  key?: string,
  signal?: AbortSignal,
): Promise<T> {
  try {
    const response =
      (await browserTransfer(path, method, serializedBody, key, signal)) ??
      (await fetch(`/api/${path}`, {
        method,
        credentials: 'same-origin',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
        ...(serializedBody === undefined ? {} : { body: serializedBody }),
      }));
    return await responseJson<T>(response);
  } catch (error) {
    if (path !== 'session' && path !== 'operator/session') notifyAuthenticationRequired(error);
    throw error;
  }
}
export const isMissing = (error: unknown) => error instanceof ApiError && error.status === 404;
export const isUnknownItem = (error: unknown) =>
  error instanceof ApiError && (error.status === 404 || error.status === 400);
export function useApi<T>(path: string, interval?: number, keepPrevious = false) {
  return useQuery({
    queryKey: ['api', path],
    queryFn: ({ signal }) => api<T>(path, 'GET', undefined, undefined, signal),
    refetchInterval: (query) =>
      path.startsWith('platform/') && isMissing(query.state.error) ? false : interval,
    placeholderData: keepPrevious ? keepPreviousData : undefined,
    retry: false,
  });
}
export function useAction<T = unknown>(
  path: string,
  method = 'POST',
  idempotent = false,
  options: { successMessage?: string | false } = {},
) {
  const client = useQueryClient();
  const submission = useRef<{ body: string; key: string } | null>(null);
  return useMutation({
    meta: {
      successMessage:
        options.successMessage ??
        (method === 'DELETE'
          ? 'Deleted'
          : method === 'PUT' || method === 'PATCH'
            ? 'Changes saved'
            : 'Request completed'),
    },
    mutationFn: (body: unknown) => {
      const serialized = JSON.stringify(body);
      if (idempotent) {
        if (submission.current?.body !== serialized)
          submission.current = { body: serialized, key: crypto.randomUUID() };
      }
      return apiSerialized<T>(
        path,
        method,
        idempotent ? submission.current!.body : serialized,
        submission.current?.key,
      );
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['api'] }),
  });
}
export type Session = {
  user: { id: string; name: string; email: string; mfa_enabled: boolean; staff: boolean };
  principal: {
    orgId: string;
    environmentId: string;
    role: 'owner' | 'admin' | 'developer' | 'viewer';
    production: boolean;
  };
  organizations: {
    id: string;
    name: string;
    role: string;
    environments: { id: string; name: string }[];
  }[];
};
export type Workflow = {
  workflowId: string;
  name: string;
  description: string;
  tags: string[];
  severity: string;
  active: boolean;
  critical: boolean;
  payloadSchema: Record<string, unknown>;
  defaults: Record<string, boolean>;
  preferences: Record<string, boolean>;
  steps: { stepId: string; name: string; type: string; controlValues: Record<string, unknown> }[];
};
export type WorkflowRow = {
  id: string;
  identifier: string;
  definition: Workflow;
  source_definition?: Workflow;
  revision: number;
  updated_at: string;
};
export const date = (value: unknown) =>
  value
    ? new Date(String(value)).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
    : '—';
export const pretty = (value: unknown) => JSON.stringify(value, null, 2);
export function duration(ms: number) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} s`;
  if (ms < 5400000) return `${Math.round(ms / 60000)} min`;
  return `${(ms / 3600000).toLocaleString(undefined, { maximumFractionDigits: 1 })} h`;
}

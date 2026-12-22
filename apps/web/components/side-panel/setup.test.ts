import { afterEach, expect, it, vi } from 'vitest';
import { savedSetupReply, saveSetupReply, setupKey, setupOf, setupSteps } from './setup';

const nothing = { keys: 0, testEmails: 0, contacts: 0, domains: [] };
afterEach(() => vi.unstubAllGlobals());

it('names the first step that is not done, in order', () => {
  expect(setupOf(nothing)).toMatchObject({ done: 0, total: 4, next: { id: 'key' } });
  expect(setupOf({ ...nothing, keys: 1 })?.next.id).toBe('test');
  expect(setupOf({ ...nothing, keys: 1, testEmails: 2 })?.next.id).toBe('contacts');
  expect(setupOf({ ...nothing, contacts: 8 })).toMatchObject({ done: 1, next: { id: 'key' } });
});
it('is over once every step is done', () => {
  const domains = [{ id: 'one', status: 'verified' }];
  expect(setupOf({ keys: 1, testEmails: 1, contacts: 1, domains })).toBeNull();
});
it('opens the domain that still waits for its records', () => {
  const step = (domains: { id: string; status: string }[]) =>
    setupSteps({ ...nothing, domains }).at(-1)!;
  expect(step([]).href).toBe('/domains');
  expect(step([{ id: 'one', status: 'pending' }])).toMatchObject({
    href: '/domains/one',
    done: false,
  });
});
it('remembers the answer per person and environment, and survives blocked storage', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  saveSetupReply(setupKey('ada', 'dev'), 'domain');
  expect(savedSetupReply(setupKey('ada', 'dev'))).toBe('domain');
  expect(savedSetupReply(setupKey('ada', 'prod'))).toBeNull();
  vi.stubGlobal('localStorage', undefined);
  saveSetupReply(setupKey('ada', 'dev'), 'finished');
  expect(savedSetupReply(setupKey('ada', 'dev'))).toBeNull();
});

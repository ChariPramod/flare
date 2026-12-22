import { expect, it } from 'vitest';
import { isPlatformTarget, platformPath } from './platform-paths';

it('maps the monitoring sections to the Rust API', () => {
  expect(platformPath(['platform', 'emails', 'abc', 'timeline'])).toBe('/emails/abc/timeline');
  expect(platformPath(['platform', 'metrics', 'latency'])).toBe('/metrics/latency');
  expect(platformPath(['platform', 'health', 'deliverability'])).toBe('/health/deliverability');
  expect(platformPath(['platform', 'broadcasts', 'abc', 'statistics'])).toBe(
    '/broadcasts/abc/statistics',
  );
  expect(platformPath(['platform', 'domains', 'a b'])).toBe('/domains/a%20b');
  expect(platformPath(['platform', 'workflows', 'welcome', 'runs', 'abc', 'retry'])).toBe(
    '/workflows/welcome/runs/abc/retry',
  );
  expect(platformPath(['platform', 'automations', 'abc', 'simulate'])).toBe(
    '/automations/abc/simulate',
  );
});
it('keeps service endpoints and unknown sections out of the dashboard', () => {
  for (const path of [
    ['platform'],
    ['platform', 'metrics'],
    ['platform', 'health'],
    ['platform', 'livez'],
    ['platform', 'internal', 'metrics'],
    ['platform', 'v1', 'emails'],
    ['platform', 'api-keys'],
    ['platform', 'emails', '..', 'metrics'],
    ['emails'],
  ])
    expect(platformPath(path)).toBeUndefined();
});
it('recognises the same targets with a query', () => {
  expect(isPlatformTarget('/logs?limit=20')).toBe(true);
  expect(isPlatformTarget('/metrics/latency?start_date=2026-12-01')).toBe(true);
  expect(isPlatformTarget('/metrics?x=/emails')).toBe(false);
  expect(isPlatformTarget('/v1/emails')).toBe(false);
});

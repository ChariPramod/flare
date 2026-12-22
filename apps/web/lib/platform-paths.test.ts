import { expect, it } from 'vitest';
import { isPlatformTarget, platformPath } from './platform-paths';

it('maps the monitoring sections to the Rust API', () => {
  expect(platformPath(['platform', 'emails', 'abc', 'timeline'])).toBe('/emails/abc/timeline');
  expect(platformPath(['platform', 'metrics'])).toBe('/metrics');
  expect(platformPath(['platform', 'metrics', 'latency'])).toBe('/metrics/latency');
  expect(platformPath(['platform', 'health', 'deliverability'])).toBe('/health/deliverability');
  expect(platformPath(['platform', 'broadcasts', 'abc', 'statistics'])).toBe(
    '/broadcasts/abc/statistics',
  );
  expect(platformPath(['platform', 'domains', 'a b'])).toBe('/domains/a%20b');
  expect(platformPath(['platform', 'suppressions', 'batch', 'add'])).toBe(
    '/suppressions/batch/add',
  );
  expect(platformPath(['platform', 'workflows', 'welcome', 'runs', 'abc', 'retry'])).toBe(
    '/workflows/welcome/runs/abc/retry',
  );
  expect(platformPath(['platform', 'automations', 'abc', 'simulate'])).toBe(
    '/automations/abc/simulate',
  );
});
it('maps the settings and account sections to the Rust API', () => {
  expect(platformPath(['platform', 'me', 'password'])).toBe('/me/password');
  expect(platformPath(['platform', 'sessions', 'revoke-others'])).toBe('/sessions/revoke-others');
  expect(platformPath(['platform', 'api-keys', 'abc', 'rotate'])).toBe('/api-keys/abc/rotate');
  expect(platformPath(['platform', 'invitations', 'abc', 'resend'])).toBe(
    '/invitations/abc/resend',
  );
  expect(platformPath(['platform', 'audit-logs', 'export'])).toBe('/audit-logs/export');
});
it('maps the audience sections to the Rust API', () => {
  expect(platformPath(['platform', 'contacts', 'imports', 'abc', 'cancel'])).toBe(
    '/contacts/imports/abc/cancel',
  );
  expect(platformPath(['platform', 'segments', 'preview'])).toBe('/segments/preview');
});
it('maps the people of workflows and the integrations to the Rust API', () => {
  expect(platformPath(['platform', 'subscribers', 'ada', 'runs'])).toBe('/subscribers/ada/runs');
  expect(platformPath(['platform', 'topics', 'releases', 'subscribers', 'batch'])).toBe(
    '/topics/releases/subscribers/batch',
  );
  expect(platformPath(['platform', 'workflow-topics', 'releases'])).toBe(
    '/workflow-topics/releases',
  );
  expect(platformPath(['platform', 'integrations', 'abc', 'test'])).toBe('/integrations/abc/test');
});
it('maps the team inboxes to the Rust API', () => {
  expect(platformPath(['platform', 'inboxes', 'abc', 'threads', 'search'])).toBe(
    '/inboxes/abc/threads/search',
  );
});
it('maps the content sections to the Rust API', () => {
  expect(platformPath(['platform', 'templates', 'abc', 'versions', '1', 'diff', '2'])).toBe(
    '/templates/abc/versions/1/diff/2',
  );
  expect(platformPath(['platform', 'layouts', 'wrapper', 'versions'])).toBe(
    '/layouts/wrapper/versions',
  );
  expect(platformPath(['platform', 'translations', 'welcome', 'fr_FR'])).toBe(
    '/translations/welcome/fr_FR',
  );
  expect(platformPath(['platform', 'images', 'abc'])).toBe('/images/abc');
});
it('maps the staff sections to the Rust API', () => {
  expect(platformPath(['platform', 'operator', 'organizations'])).toBe('/operator/organizations');
  expect(platformPath(['platform', 'operator', 'mail-routes', 'abc', '2', 'organizations'])).toBe(
    '/operator/mail-routes/abc/2/organizations',
  );
});
it('maps what the API console needs to the Rust API', () => {
  expect(platformPath(['platform', 'openapi.json'])).toBe('/openapi.json');
  expect(platformPath(['platform', 'contact-properties', 'abc'])).toBe('/contact-properties/abc');
  expect(platformPath(['platform', 'audiences', 'abc', 'contacts'])).toBe(
    '/audiences/abc/contacts',
  );
});
it('keeps service endpoints and unknown sections out of the dashboard', () => {
  for (const path of [
    ['platform'],
    ['platform', 'health'],
    ['platform', 'livez'],
    ['platform', 'internal', 'metrics'],
    ['platform', 'v1', 'emails'],
    ['platform', 'auth', 'me'],
    ['platform', 'emails', '..', 'metrics'],
    ['emails'],
  ])
    expect(platformPath(path)).toBeUndefined();
});
it('recognises the same targets with a query', () => {
  expect(isPlatformTarget('/logs?limit=20')).toBe(true);
  expect(isPlatformTarget('/metrics/latency?start_date=2026-12-01')).toBe(true);
  expect(isPlatformTarget('/metrics?period=7d')).toBe(true);
  expect(isPlatformTarget('/health?x=/emails')).toBe(false);
  expect(isPlatformTarget('/v1/emails')).toBe(false);
});
it('maps the events of automations to the Rust API', () => {
  expect(platformPath(['platform', 'events', 'send'])).toBe('/events/send');
  expect(platformPath(['platform', 'events', 'order_paid'])).toBe('/events/order_paid');
});

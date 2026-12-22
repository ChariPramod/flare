const sections = new Set([
  'activity',
  'alerts',
  'api-keys',
  'audiences',
  'audit-logs',
  'automations',
  'broadcasts',
  'contact-properties',
  'contacts',
  'domains',
  'emails',
  'events',
  'health',
  'images',
  'inbox',
  'inboxes',
  'integrations',
  'invitations',
  'layouts',
  'logs',
  'me',
  'metrics',
  'openapi.json',
  'operator',
  'segments',
  'sessions',
  'settings',
  'subscribers',
  'suppressions',
  'templates',
  'test-inbox',
  'topics',
  'translations',
  'usage',
  'webhooks',
  'workflow-topics',
  'workflows',
]);
const servicePaths = new Set(['health']);

export function platformPath(segments: readonly string[]): string | undefined {
  const [prefix, section, ...rest] = segments;
  if (prefix !== 'platform' || !section || !sections.has(section)) return undefined;
  if (servicePaths.has(section) && !rest.length) return undefined;
  if (rest.some((segment) => !segment || segment === '.' || segment === '..')) return undefined;
  return `/${[section, ...rest].map(encodeURIComponent).join('/')}`;
}

export function isPlatformTarget(target: string): boolean {
  return platformPath(['platform', ...target.split('?')[0]!.slice(1).split('/')]) !== undefined;
}

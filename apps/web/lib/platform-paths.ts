const sections = new Set([
  'activity',
  'alerts',
  'broadcasts',
  'domains',
  'emails',
  'health',
  'logs',
  'metrics',
  'settings',
  'test-inbox',
  'usage',
  'webhooks',
]);
const servicePaths = new Set(['health', 'metrics']);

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

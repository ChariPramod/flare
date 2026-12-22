export const utmFields = [
  { key: 'source', label: 'Source', help: 'Where the visit comes from.', example: 'newsletter' },
  { key: 'medium', label: 'Medium', help: 'The kind of channel.', example: 'email' },
  { key: 'campaign', label: 'Campaign', help: 'What it is about.', example: 'october-update' },
  { key: 'term', label: 'Term', help: 'A keyword, if you use one.', example: 'pro-plan' },
  { key: 'content', label: 'Content', help: 'Tells two emails apart.', example: 'reminder' },
] as const;
export type UtmKey = (typeof utmFields)[number]['key'];
export type Utm = Partial<Record<UtmKey, string>>;
export const longestTag = 200;

export function cleanUtm(utm: Utm | null | undefined): Utm | null {
  const kept = utmFields.flatMap(({ key }) => {
    const value = utm?.[key]?.trim();
    return value ? [[key, value]] : [];
  });
  return kept.length ? (Object.fromEntries(kept) as Utm) : null;
}

export const slug = (text: string) =>
  text
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 60);

export function tagLink(link: string, utm: Utm | null): string {
  const cut = link.indexOf('#');
  const address = cut < 0 ? link : link.slice(0, cut);
  const fragment = cut < 0 ? '' : link.slice(cut);
  const at = address.indexOf('?');
  const query = at < 0 ? undefined : address.slice(at + 1);
  const used = new Set(
    [...new URLSearchParams(query ?? '').keys()].map((name) => name.toLowerCase()),
  );
  const tags = new URLSearchParams(
    Object.entries(cleanUtm(utm) ?? {})
      .map(([key, value]) => [`utm_${key}`, value] as [string, string])
      .filter(([name]) => !used.has(name)),
  ).toString();
  if (!tags) return link;
  const join = query === undefined ? '?' : query === '' || address.endsWith('&') ? '' : '&';
  return `${address}${join}${tags}${fragment}`;
}

const isWeb = (link: string) => /^https?:\/\//i.test(link);

export function firstLink(html: string): string | undefined {
  const found = html.matchAll(/<a\s[^>]*?href\s*=\s*("([^"]*)"|'([^']*)')/gi);
  for (const [, , double, single] of found) {
    const link = (double ?? single ?? '').trim().replaceAll('&amp;', '&');
    if (isWeb(link) && !link.includes('{{')) return link;
  }
}

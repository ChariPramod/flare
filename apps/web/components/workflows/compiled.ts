import { api, type Workflow } from '../../lib/api';

const slot = /{{payload\.__flare_i18n\.([a-z0-9_]+)}}/g;

export async function compile(workflow: Workflow, locale: string) {
  const { definition, resolved } = await api<{
    definition: Workflow;
    resolved: Record<string, string>;
  }>('content/preview', 'POST', { workflow, locale });
  return JSON.parse(
    JSON.stringify(definition).replace(slot, (_, key: string) =>
      JSON.stringify(resolved[key] ?? '').slice(1, -1),
    ),
  ) as Workflow;
}

const escaped: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
export const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (sign) => escaped[sign]!);

const value = /{{{?\s*((?:payload|subscriber)(?:\.\w+)+)\s*(?:\|[^}]*)?}?}}/g;

export function fillSample(html: string, sample: Record<string, unknown>) {
  return html.replace(value, (written, path: string) => {
    const found = path
      .split('.')
      .reduce<unknown>(
        (now, part) =>
          now && typeof now === 'object' ? (now as Record<string, unknown>)[part] : undefined,
        sample,
      );
    if (found === undefined || found === null) return written;
    return escapeHtml(typeof found === 'object' ? JSON.stringify(found) : String(found));
  });
}

export const translatedKeys = (values: unknown) => [
  ...new Set(
    [...JSON.stringify(values ?? {}).matchAll(/{{{?\s*t\.([^\s}|]+)/g)].map(([, key]) => key!),
  ),
];

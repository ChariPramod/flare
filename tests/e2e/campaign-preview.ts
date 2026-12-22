import type { TemplateContent } from './contract.js';

type Row = Record<string, unknown>;

const field = /\{\{\{?\s*([\w.]+)\s*\}?\}\}/g;
const marks: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (mark) => marks[mark]!);

export const recipientValues = (defaults: Row, contact: Row): Row => ({
  ...defaults,
  ...(contact.properties as Row | undefined),
  email: contact.email,
  first_name: contact.first_name || defaults.first_name,
  last_name: contact.last_name || defaults.last_name,
  FLARE_UNSUBSCRIBE_URL: 'https://example.test/preferences/preview',
});

export function renderContentPreview({ subject, html, text }: TemplateContent, values: Row) {
  const fill = (source: string, change = (value: string) => value) =>
    source.replace(field, (_match, name: string) => change(String(values[name] ?? '')));
  const used = [subject, html, text ?? ''].flatMap((source) =>
    [...source.matchAll(field)].map((match) => match[1]!),
  );
  const missing = [...new Set(used)].filter((name) => !String(values[name] ?? '').trim());
  return {
    subject: fill(subject),
    html: fill(html, escapeHtml),
    text: text === undefined ? null : fill(text),
    missing_variables: missing,
    missing_variable_count: missing.length,
  };
}

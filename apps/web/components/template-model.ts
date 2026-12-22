import type { Author } from './content-author';
import type { SavedDesign } from './email-builder/design';

export type TemplateRow = {
  id: string;
  name: string;
  alias: string | null;
  status: 'draft' | 'published';
  archived: boolean;
  subject: string | null;
  versions: number;
  saved_by: Author;
  html?: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
};
export type VariableType = 'string' | 'number' | 'boolean' | 'object' | 'list';
export type Variable = { key: string; type: VariableType; fallback_value?: unknown };
export type TemplateRecord = {
  id: string;
  name: string;
  alias: string | null;
  status: 'draft' | 'published';
  from: string | null;
  subject: string | null;
  html: string;
  text: string | null;
  variables: Variable[];
  has_unpublished_versions: boolean;
  published_at: string | null;
  updated_at: string;
};
export type PublishedTemplate = {
  id: string;
  version: number;
  current_version: number;
  subject: string;
  html: string;
  text_body: string | null;
  variables: Record<string, unknown>;
  design?: SavedDesign | null;
  versions: { version: number; created_at: string }[];
};
export type TemplateVersion = {
  id: string;
  version: number;
  subject: string | null;
  current: boolean;
  note: string | null;
  created_by: Author;
  created_at: string;
};
export type VariableList = {
  data: (Variable & { required: boolean; provided: boolean })[];
  example: Record<string, unknown>;
};
export type MissingVariable = { name: string; part: 'subject' | 'html' | 'text'; line: number };

export const fallbacksOf = (variables: Variable[]) =>
  Object.fromEntries(variables.map(({ key, fallback_value }) => [key, fallback_value ?? null]));

function typeOf(value: unknown): VariableType {
  if (Array.isArray(value)) return 'list';
  if (typeof value === 'number' || typeof value === 'boolean') return typeof value as VariableType;
  return typeof value === 'object' ? 'object' : 'string';
}

export function variablesFrom(text: string, known: Variable[]): Variable[] {
  const values: unknown = JSON.parse(text);
  if (!values || typeof values !== 'object' || Array.isArray(values))
    throw new Error('Write the fallbacks as one JSON object, such as {"first_name": "there"}.');
  return Object.entries(values).map(([key, value]) =>
    value === null
      ? { key, type: known.find((item) => item.key === key)?.type ?? 'string' }
      : { key, type: typeOf(value), fallback_value: value },
  );
}

const partNames = { subject: 'the subject', html: 'the HTML', text: 'the plain text' };
export function missingWords(missing: MissingVariable[]) {
  const places = new Map<string, string[]>();
  for (const { name, part, line } of missing) {
    const place = part === 'subject' ? partNames.subject : `line ${line} of ${partNames[part]}`;
    places.set(name, [...(places.get(name) ?? []), place]);
  }
  return [...places].map(([name, where]) => ({ name, where: [...new Set(where)].join(', ') }));
}

export type DiffLine = { kind: 'added' | 'removed' | 'same' | 'gap'; text: string };
export function diffLines(diff: string): DiffLine[] {
  const lines = diff.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.flatMap((line, index): DiffLine[] => {
    if (index < 2 && /^(---|\+\+\+)( |$)/.test(line)) return [];
    if (line.startsWith('@@')) return index > 2 ? [{ kind: 'gap', text: '⋯' }] : [];
    if (line.startsWith('\\')) return [];
    const kind = line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : 'same';
    return [{ kind, text: line.slice(1) }];
  });
}

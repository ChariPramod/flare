import type { ZodIssue } from 'zod';
import { designSchema, limits, parseDesign, type Design, type RichNode } from './design';
import { fieldToken } from './render';

export function cut(text: string, max: number) {
  if (text.length <= max) return text;
  let end = Math.max(0, max);
  for (const match of text.matchAll(fieldToken))
    if (match.index < end && match.index + match[0].length > end) end = match.index;
  if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end--;
  return text.slice(0, end);
}

const allSpans = (content: RichNode[]) =>
  content.flatMap((node) => (node.type === 'p' ? node.spans : node.items.flat()));
export const richLength = (content: RichNode[]) =>
  allSpans(content).reduce((total, span) => total + span.text.length, 0);
export const hasLongLink = (content: RichNode[]) =>
  allSpans(content).some((span) => (span.link?.length ?? 0) > limits.line);

export function cutRich(content: RichNode[], max: number): RichNode[] {
  let room = max;
  const spans = (source: Extract<RichNode, { type: 'p' }>['spans']) =>
    source.flatMap(({ link, ...span }) => {
      const text = cut(span.text, room);
      room = text.length < span.text.length ? 0 : room - text.length;
      return text
        ? [{ ...span, text, ...(link && link.length <= limits.line ? { link } : {}) }]
        : [];
    });
  return content.flatMap((node): RichNode[] => {
    if (room <= 0) return [];
    if (node.type === 'p') return [{ type: 'p', spans: spans(node.spans) }];
    return [{ type: node.type, items: node.items.flatMap((i) => (room > 0 ? [spans(i)] : [])) }];
  });
}

const count = (value: unknown) => Number(value).toLocaleString('en');
export const textLimit = `This text can have up to ${count(limits.line)} characters.`;
export const linkLimit = `A link you pasted was left out: a web address can have up to ${count(limits.line)} characters.`;
export const richLimit = `A text block can have up to ${count(limits.run)} characters. Add another text block for more.`;

function explain(issue: ZodIssue & { code: 'too_big' }) {
  const [area, , inside] = issue.path;
  if (issue.type === 'string') {
    const last = issue.path.at(-1);
    if (area === 'preheader')
      return `The preview line can have up to ${count(issue.maximum)} characters.`;
    if (issue.path.includes('content') && last === 'text') return richLimit;
    const name =
      last === 'link' || last === 'src'
        ? 'A web address'
        : last === 'text'
          ? 'A heading'
          : last === 'label'
            ? 'A button'
            : 'This text';
    return `${name} can have up to ${count(issue.maximum)} characters.`;
  }
  if (issue.path.length === 1) return `An email can have up to ${count(issue.maximum)} blocks.`;
  if (inside === 'columns' && !issue.path.includes('content'))
    return `A column can have up to ${count(issue.maximum)} blocks.`;
  return 'This text block has too many lines or styles. Use two text blocks instead.';
}

function sizeIssues(saved: unknown) {
  const result = designSchema.safeParse(saved);
  if (result.success) return [];
  const sizes = result.error.issues.filter(
    (issue) => issue.code === 'too_big' && (issue.type === 'string' || issue.type === 'array'),
  ) as (ZodIssue & { code: 'too_big' })[];
  return sizes.length === result.error.issues.length ? sizes : [];
}

export function limitProblem(saved: unknown) {
  const [first] = sizeIssues(saved);
  return first ? explain(first) : null;
}

export function shortenDesign(saved: unknown): Design | null {
  const copy = structuredClone(saved) as Record<string | number, unknown>;
  for (const issue of sizeIssues(saved)) {
    const key = issue.path.at(-1)!;
    const parent = issue.path
      .slice(0, -1)
      .reduce<unknown>((value, part) => (value as typeof copy | undefined)?.[part], copy) as
      typeof copy | undefined;
    const value = parent?.[key];
    const max = Number(issue.maximum);
    if (typeof value === 'string') parent![key] = cut(value, max);
    if (Array.isArray(value)) {
      const last = value.at(-1);
      parent![key] =
        last?.type === 'footer' ? [...value.slice(0, max - 1), last] : value.slice(0, max);
    }
  }
  return parseDesign(copy);
}

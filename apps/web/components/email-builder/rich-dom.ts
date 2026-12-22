import { fieldLabel } from './field-label';
import type { RichNode, Span } from './design';
import { escapeText, safeLink, splitFields } from './render';

const chip = (name: string) =>
  `<span contenteditable="false" data-field="${escapeText(name)}">${escapeText(fieldLabel(name))}</span>\u200B`;

export function inlineHtml(source: string) {
  return splitFields(source)
    .map((part) => ('field' in part ? chip(part.field) : escapeText(part.text)))
    .join('')
    .replace(/\n/g, '<br>');
}

function spansToHtml(spans: Span[]) {
  const html = spans
    .map((span) => {
      let content = inlineHtml(span.text);
      if (span.italic) content = `<i>${content}</i>`;
      if (span.bold) content = `<b>${content}</b>`;
      return span.link === undefined
        ? content
        : `<a href="${escapeText(safeLink(span.link) || '#')}" data-link="${escapeText(span.link)}">${content}</a>`;
    })
    .join('');
  return html && !spans.at(-1)!.text.endsWith('\n') ? html : `${html}<br>`;
}

export function richToHtml(content: RichNode[]) {
  return (content.length ? content : [{ type: 'p' as const, spans: [] }])
    .map((node) =>
      node.type === 'p'
        ? `<p>${spansToHtml(node.spans)}</p>`
        : `<${node.type}>${node.items.map((item) => `<li>${spansToHtml(item)}</li>`).join('')}</${node.type}>`,
    )
    .join('');
}

type Marks = Omit<Span, 'text'>;
const blockTags = new Set(
  'P DIV H1 H2 H3 H4 H5 H6 LI UL OL BLOCKQUOTE PRE TABLE TBODY THEAD TR TD TH SECTION ARTICLE HEADER FOOTER'.split(
    ' ',
  ),
);
const skipped = new Set(['SCRIPT', 'STYLE', 'META', 'TITLE', 'HEAD', 'TEMPLATE', 'IFRAME', 'SVG']);

export function domToRich(root: Node): RichNode[] {
  const result: RichNode[] = [];
  let spans: Span[] = [];
  let open = false;
  let list: { type: 'ul' | 'ol'; items: Span[][] } | null = null;

  const push = (text: string, marks: Marks) => {
    if (!text) return;
    const last = spans.at(-1);
    if (
      last &&
      last.bold === marks.bold &&
      last.italic === marks.italic &&
      last.link === marks.link
    )
      last.text += text;
    else
      spans.push({
        text,
        ...(marks.bold && { bold: marks.bold }),
        ...(marks.italic && { italic: marks.italic }),
        ...(marks.link !== undefined && { link: marks.link }),
      });
  };
  const flush = (keepEmpty: boolean) => {
    const last = spans.at(-1);
    if (last?.text.endsWith('\n')) {
      last.text = last.text.slice(0, -1);
      if (!last.text) spans.pop();
    }
    if (spans.length || keepEmpty) {
      if (list) list.items.push(spans);
      else result.push({ type: 'p', spans });
    }
    spans = [];
    open = false;
  };
  const walk = (node: Node, marks: Marks) => {
    if (node.nodeType === 3) {
      const text = (node.nodeValue ?? '').replace(/\u200B/g, '').replace(/[\t\r\n ]+/g, ' ');
      if (text.trim() || (open && spans.length)) {
        open = true;
        push(text.replace(/\u00A0/g, ' '), marks);
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as HTMLElement;
    const tag = element.tagName.toUpperCase();
    if (skipped.has(tag)) return;
    const field = element.getAttribute('data-field');
    if (field) {
      open = true;
      push(
        field === 'FLARE_UNSUBSCRIBE_URL' ? '{{{FLARE_UNSUBSCRIBE_URL}}}' : `{{${field}}}`,
        marks,
      );
      return;
    }
    if (tag === 'BR') {
      open = true;
      push('\n', marks);
      return;
    }
    if (tag === 'UL' || tag === 'OL') {
      flush(false);
      const outer = list;
      list ??= { type: tag === 'UL' ? 'ul' : 'ol', items: [] };
      for (const child of element.childNodes) walk(child, marks);
      flush(false);
      if (!outer) {
        if (list.items.length) result.push(list);
        list = null;
      }
      return;
    }
    if (blockTags.has(tag)) {
      flush(false);
      const before = result.length + (list?.items.length ?? 0);
      for (const child of element.childNodes) walk(child, marks);
      const leaf = !['UL', 'OL', 'TABLE', 'TBODY', 'THEAD', 'TR'].includes(tag);
      flush(leaf && result.length + (list?.items.length ?? 0) === before && (open || tag === 'P'));
      return;
    }
    const next: Marks = { ...marks };
    const weight = element.style?.fontWeight;
    if (tag === 'B' || tag === 'STRONG' || weight === 'bold' || Number(weight) >= 600)
      next.bold = true;
    if (weight === 'normal' || weight === '400') delete next.bold;
    if (tag === 'I' || tag === 'EM' || element.style?.fontStyle === 'italic') next.italic = true;
    if (tag === 'A') {
      const href = element.getAttribute('data-link') ?? element.getAttribute('href') ?? '';
      if (href) next.link = href;
    }
    for (const child of element.childNodes) walk(child, next);
  };
  for (const child of root.childNodes) walk(child, {});
  flush(false);
  return result;
}

export function domToLine(root: Node) {
  return domToRich(root)
    .flatMap((node) => (node.type === 'p' ? [node.spans] : node.items))
    .map((spans) => spans.map((span) => span.text).join(''))
    .join(' ')
    .replace(/\s*\n\s*/g, ' ');
}

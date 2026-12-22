import { allBlocks, fonts, type Block, type Design, type RichNode, type Span } from './design';

export const unsubscribeUrl = '{{{FLARE_UNSUBSCRIBE_URL}}}';
export const cardPadding = 32;
export const columnGap = 24;
export const headingSizes = {
  1: { size: 34, line: 1.2 },
  2: { size: 24, line: 1.3 },
  3: { size: 18, line: 1.4 },
} as const;
export const textSize = { size: 16, line: 1.6 };
export const smallSize = { size: 13, line: 1.6 };
export const buttonPadding = { y: 14, x: 28 };
export const cornerRadius = 6;

export const fieldToken =
  /\{\{\{\s*(FLARE_UNSUBSCRIBE_URL)\s*\}\}\}|\{\{\s*([a-zA-Z]\w*(?:\.[a-zA-Z]\w*)*)\s*\}\}/g;
const reserved = ['constructor', 'prototype', '__proto__'];
type Part = { text: string } | { field: string };

export function splitFields(source: string): Part[] {
  const parts: Part[] = [];
  let from = 0;
  for (const match of source.matchAll(fieldToken)) {
    const field = (match[1] ?? match[2])!;
    if (field.split('.').some((part) => reserved.includes(part))) continue;
    if (match.index > from) parts.push({ text: source.slice(from, match.index) });
    parts.push({ field });
    from = match.index + match[0].length;
  }
  if (from < source.length) parts.push({ text: source.slice(from) });
  return parts;
}

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '{': '&#123;',
  '}': '&#125;',
};
export const escapeText = (value: string) =>
  value.replace(/[&<>"'{}]/g, (character) => entities[character]!);

export function escapeWithFields(source: string) {
  return splitFields(source)
    .map((part) =>
      'text' in part
        ? escapeText(part.text)
        : part.field === 'FLARE_UNSUBSCRIBE_URL'
          ? unsubscribeUrl
          : `{{${part.field}}}`,
    )
    .join('');
}

function protectPlainText(source: string) {
  const parts = splitFields(source);
  return parts
    .map((part, index) => {
      if ('field' in part) return `{{${part.field}}}`;
      let text = part.text.replace(/[{}](?=[{}%#])/g, '$& ');
      if (index > 0 && /^[{}]/.test(text)) text = ` ${text}`;
      if (index < parts.length - 1 && /[{}]$/.test(text)) text = `${text} `;
      return text;
    })
    .join('');
}

export function safeLink(source: string) {
  const value = splitFields(source)
    .map((part) =>
      'text' in part
        ? part.text
        : part.field === 'FLARE_UNSUBSCRIBE_URL'
          ? unsubscribeUrl
          : `{{${part.field}}}`,
    )
    .join('')
    .trim();
  if (value === unsubscribeUrl) return value;
  if (/^https?:\/\/[^\s/]/i.test(value) || /^(mailto|tel):\S/i.test(value))
    return value.replace(/\s/g, '%20');
  if (/^[^\s@/:{}]+@[^\s@/:{}]+\.[^\s@/:{}]+$/.test(value)) return `mailto:${value}`;
  if (/^[\p{L}\d-]+(\.[\p{L}\d-]+)+([/?#:]|$)/u.test(value))
    return `https://${value.replace(/\s/g, '%20')}`;
  return '';
}
export function safeImage(source: string) {
  const link = safeLink(source);
  return /^https?:/i.test(link) ? link : '';
}

function channels(colour: string) {
  return [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
}
function luminance(colour: string) {
  const [r, g, b] = channels(colour).map((value) => {
    const share = value / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
export function contrast(first: string, second: string) {
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}
export function mix(from: string, to: string, share: number) {
  const target = channels(to);
  return `#${channels(from)
    .map((value, index) =>
      Math.round(value + (target[index]! - value) * share)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}
export const readableOn = (background: string) =>
  contrast('#ffffff', background) >= contrast('#1a1a1f', background) ? '#ffffff' : '#1a1a1f';
function readable(colour: string, background: string, towards: string) {
  let result = colour;
  for (let share = 0.1; contrast(result, background) < 4.5 && share <= 1; share += 0.1)
    result = mix(colour, towards, share);
  return result;
}

const night = { background: '#17171b', surface: '#232329', text: '#eeeef2' };
export function palette(style: Design['style']) {
  return {
    muted: readable(mix(style.text, style.surface, 0.35), style.surface, style.text),
    line: mix(style.text, style.surface, 0.85),
    button: readableOn(style.brand),
  };
}

type Context = { width: number; design: Design; colours: ReturnType<typeof palette> };
const css = (rules: Record<string, string | number>) =>
  Object.entries(rules)
    .map(([name, value]) => `${name}:${value}`)
    .join(';');
const table = 'role="presentation" border="0" cellpadding="0" cellspacing="0"';

function type(context: Context, size: { size: number; line: number }, colour: string) {
  return {
    margin: 0,
    'font-family': fonts[context.design.style.font].stack,
    'font-size': `${size.size}px`,
    'line-height': size.line,
    color: colour,
  };
}

function link(href: string, content: string, style: string, name = '') {
  return href
    ? `<a href="${escapeWithFields(href)}"${name ? ` class="${name}"` : ''} target="_blank" style="${style}">${content}</a>`
    : content;
}

function spansHtml(context: Context, spans: Span[]) {
  return spans
    .map((span) => {
      let content = escapeWithFields(span.text).replace(/\n/g, '<br>');
      if (span.italic) content = `<em>${content}</em>`;
      if (span.bold) content = `<strong>${content}</strong>`;
      return link(
        safeLink(span.link ?? ''),
        content,
        css({ color: context.design.style.brand, 'text-decoration': 'underline' }),
        'fl-link',
      );
    })
    .join('');
}

function richHtml(context: Context, content: RichNode[], align: string) {
  const base = { ...type(context, textSize, context.design.style.text), 'text-align': align };
  return content
    .map((node, index) => {
      const margin = index === content.length - 1 ? '0' : '0 0 14px';
      if (node.type === 'p')
        return `<p class="fl-text" style="${css({ ...base, margin })}">${spansHtml(context, node.spans) || '&nbsp;'}</p>`;
      const items = node.items
        .map(
          (item) =>
            `<li class="fl-text" style="${css({ ...base, margin: '0 0 6px' })}">${spansHtml(context, item)}</li>`,
        )
        .join('');
      return `<${node.type} style="${css({ margin, padding: '0 0 0 24px' })}">${items}</${node.type}>`;
    })
    .join('');
}

function blockHtml(context: Context, block: Block): string {
  const { style } = context.design;
  switch (block.type) {
    case 'heading': {
      if (!block.text.trim()) return '';
      const size = headingSizes[block.level];
      return `<h${block.level} class="fl-text" style="${css({ ...type(context, size, style.text), 'font-weight': 'bold', 'text-align': block.align })}">${escapeWithFields(block.text)}</h${block.level}>`;
    }
    case 'text':
      return richHtml(context, block.content, block.align);
    case 'image': {
      const source = safeImage(block.src);
      if (!source) return '';
      const width = Math.round((context.width * block.width) / 100);
      const picture = `<img src="${escapeWithFields(source)}" alt="${escapeWithFields(block.alt)}" width="${width}" style="${css({ display: 'inline-block', width: '100%', 'max-width': `${width}px`, height: 'auto', border: 0, 'vertical-align': 'top', 'font-family': fonts[style.font].stack, 'font-size': '14px', color: context.colours.muted })}">`;
      return `<div style="${css({ 'text-align': block.align, 'font-size': 0, 'line-height': 0 })}">${link(safeLink(block.link), picture, 'text-decoration:none')}</div>`;
    }
    case 'button': {
      if (!block.label.trim()) return '';
      const inner = css({
        display: block.full ? 'block' : 'inline-block',
        padding: `${buttonPadding.y}px ${buttonPadding.x}px`,
        'font-family': fonts[style.font].stack,
        'font-size': '16px',
        'line-height': 1.25,
        'font-weight': 'bold',
        color: context.colours.button,
        'text-decoration': 'none',
        'text-align': 'center',
        'border-radius': `${cornerRadius}px`,
        'mso-padding-alt': 0,
      });
      const href = safeLink(block.link);
      const label = escapeWithFields(block.label);
      const content = href ? link(href, label, inner) : `<span style="${inner}">${label}</span>`;
      return `<table ${table} align="${block.align}"${block.full ? ' width="100%"' : ''} style="${css({ 'border-collapse': 'separate', ...(block.full ? { width: '100%' } : {}) })}"><tr><td align="center" bgcolor="${style.brand}" style="${css({ 'background-color': style.brand, 'border-radius': `${cornerRadius}px`, 'mso-padding-alt': `${buttonPadding.y}px ${buttonPadding.x}px` })}">${content}</td></tr></table>`;
    }
    case 'divider':
      return `<table ${table} width="100%" style="width:100%"><tr><td class="fl-line" style="${css({ 'border-top': `1px solid ${context.colours.line}`, 'font-size': 0, 'line-height': 0, height: '1px' })}">&nbsp;</td></tr></table>`;
    case 'spacer':
      return `<div style="${css({ height: `${block.height}px`, 'line-height': `${block.height}px`, 'font-size': 0 })}">&nbsp;</div>`;
    case 'columns': {
      const width = Math.floor((context.width - columnGap) / 2);
      const sides = block.columns.map((side) => rowsHtml({ ...context, width }, side));
      const column = (content: string, side: number) =>
        `<div class="fl-column" style="${css({ display: 'inline-block', width: '100%', 'max-width': `${width}px`, 'vertical-align': 'top', 'font-size': '16px', 'text-align': 'left', ...(side ? {} : { 'margin-right': `${columnGap}px` }) })}">${content}</div>`;
      return `<div style="font-size:0;text-align:left"><!--[if mso]><table ${table} width="${context.width}"><tr><td width="${width}" valign="top"><![endif]-->${column(sides[0]!, 0)}<!--[if mso]></td><td width="${columnGap}"></td><td width="${width}" valign="top"><![endif]-->${column(sides[1]!, 1)}<!--[if mso]></td></tr></table><![endif]--></div>`;
    }
    case 'footer': {
      const base = css({
        ...type(context, smallSize, context.colours.muted),
        'text-align': 'center',
      });
      const lines = [block.company, block.address]
        .filter((value) => value.trim())
        .map((value) => escapeWithFields(value).replace(/\n/g, '<br>'));
      const leave = `<a href="${unsubscribeUrl}" class="fl-muted" target="_blank" style="${css({ color: context.colours.muted, 'text-decoration': 'underline' })}">${escapeWithFields(block.unsubscribe.trim() || 'Unsubscribe')}</a>`;
      return [...lines, leave]
        .map((value) => `<p class="fl-muted" style="${base}">${value}</p>`)
        .join('');
    }
  }
}

function rowsHtml(context: Context, blocks: Block[], padding = 0) {
  const rows = blocks
    .map((block) => {
      const content = blockHtml(context, block);
      const space = block.type === 'spacer' || block.type === 'columns' ? 0 : 10;
      return (
        content &&
        `<tr><td align="${'align' in block ? block.align : 'left'}" style="padding:${space}px ${padding}px">${content}</td></tr>`
      );
    })
    .filter(Boolean)
    .join('\n');
  return rows ? `<table ${table} width="100%" style="width:100%">\n${rows}\n</table>` : '';
}

export function renderHtml(design: Design) {
  const { style } = design;
  const colours = palette(style);
  const context = { width: style.width - cardPadding * 2, design, colours };
  const nightLink = readable(style.brand, night.surface, '#ffffff');
  const preheader = design.preheader.trim();
  const hidden = 'display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<style>
body { margin: 0; padding: 0; width: 100%; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
table { border-collapse: collapse; mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
@media only screen and (max-width: ${style.width - 1}px) {
  .fl-outer { padding: 0 !important; }
  .fl-card { border-radius: 0 !important; }
  .fl-column { max-width: 100% !important; margin-right: 0 !important; }
  .fl-content { padding: 24px 0 !important; }
}
@media (prefers-color-scheme: dark) {
  .fl-background { background-color: ${night.background} !important; }
  .fl-card { background-color: ${night.surface} !important; }
  .fl-text { color: ${night.text} !important; }
  .fl-muted { color: #b4b4be !important; }
  .fl-link { color: ${nightLink} !important; }
  .fl-line { border-color: #44444d !important; }
}
</style>
</head>
<body class="fl-background" style="margin:0;padding:0;background-color:${style.background}">
${preheader ? `<div style="${hidden}">${escapeWithFields(preheader)}${'&#847;&zwnj;&nbsp;'.repeat(60)}</div>\n` : ''}<table ${table} width="100%" class="fl-background" bgcolor="${style.background}" style="width:100%;background-color:${style.background}">
<tr><td align="center" class="fl-outer" style="padding:32px 12px">
<!--[if mso]><table ${table} width="${style.width}"><tr><td><![endif]-->
<table ${table} width="100%" class="fl-card" bgcolor="${style.surface}" style="width:100%;max-width:${style.width}px;background-color:${style.surface};border-radius:10px;border-collapse:separate">
<tr><td class="fl-content" style="padding:32px 0">
${rowsHtml(context, design.blocks, cardPadding)}
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;
}

function spansText(spans: Span[]) {
  return spans
    .map((span) => {
      const href = safeLink(span.link ?? '');
      return href && href !== span.text.trim() ? `${span.text} (${href})` : span.text;
    })
    .join('');
}

function blockText(block: Block): string {
  switch (block.type) {
    case 'heading':
      return block.text;
    case 'text':
      return block.content
        .map((node) =>
          node.type === 'p'
            ? spansText(node.spans)
            : node.items
                .map(
                  (item, index) =>
                    `${node.type === 'ul' ? '-' : `${index + 1}.`} ${spansText(item)}`,
                )
                .join('\n'),
        )
        .join('\n\n');
    case 'image':
      return safeImage(block.src)
        ? [block.alt, safeLink(block.link)].filter(Boolean).join(': ')
        : '';
    case 'button':
      return block.label.trim()
        ? [block.label, safeLink(block.link)].filter(Boolean).join(': ')
        : '';
    case 'divider':
      return '----------';
    case 'spacer':
      return '';
    case 'columns':
      return block.columns.flat().map(blockText).filter(Boolean).join('\n\n');
    case 'footer':
      return [
        block.company,
        block.address,
        `${block.unsubscribe.trim() || 'Unsubscribe'}: ${unsubscribeUrl}`,
      ]
        .filter((value) => value.trim())
        .join('\n');
  }
}

export function renderPlainText(design: Design) {
  return protectPlainText(
    design.blocks
      .map((block) => blockText(block).trim())
      .filter(Boolean)
      .join('\n\n'),
  );
}

export function usedFields(design: Design, subject = '') {
  const sources = [subject, design.preheader];
  for (const block of allBlocks(design)) {
    if (block.type === 'heading') sources.push(block.text);
    if (block.type === 'text')
      for (const node of block.content)
        for (const spans of node.type === 'p' ? [node.spans] : node.items)
          for (const span of spans) sources.push(span.text, span.link ?? '');
    if (block.type === 'image') sources.push(block.src, block.alt, block.link);
    if (block.type === 'button') sources.push(block.label, block.link);
    if (block.type === 'footer') sources.push(block.company, block.address, block.unsubscribe);
  }
  const names = sources
    .flatMap(splitFields)
    .flatMap((part) =>
      'field' in part && part.field !== 'FLARE_UNSUBSCRIBE_URL' ? [part.field] : [],
    );
  return [...new Set(names)];
}

export function usedFallbacks(design: Design, subject = ''): Record<string, string> {
  const used = usedFields(design, subject);
  return Object.fromEntries(
    Object.entries(design.fallbacks).filter(
      ([name, value]) => value && !name.includes('.') && used.includes(name),
    ),
  );
}

export function renderDesign(design: Design, subject = '') {
  return {
    html: renderHtml(design),
    text: renderPlainText(design),
    variables: usedFallbacks(design, subject),
  };
}

export function fillFields(source: string, values: Record<string, string>, html: boolean) {
  return source.replace(fieldToken, (_match, leave: string | undefined, name: string) => {
    const value = values[leave ?? name] ?? '';
    return html ? escapeText(value) : value;
  });
}

export type Issue = { id: string | null; message: string };
export function designIssues(design: Design, subject = '', known?: string[]): Issue[] {
  const issues: Issue[] = [];
  for (const name of usedFields(design, subject))
    if (known && !name.includes('.') && !known.includes(name))
      issues.push({
        id: null,
        message: `“${name}” is not one of your contact details, so it may show as blank.`,
      });
  for (const block of allBlocks(design)) {
    const add = (message: string) => issues.push({ id: block.id, message });
    if (block.type === 'image') {
      if (!safeImage(block.src))
        add('An image needs a web address that starts with https://. It is left out until then.');
      else if (!block.alt.trim()) add('Describe the image for people who cannot see it.');
      if (block.link.trim() && !safeLink(block.link)) add('The image link is not a web address.');
    }
    if (block.type === 'button') {
      if (!safeLink(block.link))
        add(`The button “${block.label || 'without a label'}” needs a link.`);
      if (!block.label.trim()) add('A button has no label. It is left out until then.');
    }
    if (
      block.type === 'text' &&
      block.content.some((node) =>
        (node.type === 'p' ? node.spans : node.items.flat()).some(
          (span) => span.link !== undefined && !safeLink(span.link),
        ),
      )
    )
      add('A link in the text is not a web address.');
    if (block.type === 'footer' && !block.address.trim())
      add('Add your postal address. Many countries require it in marketing email.');
  }
  if (!design.blocks.some((block) => block.type === 'footer'))
    issues.push({
      id: null,
      message: 'Add a footer. Campaigns cannot be sent without the unsubscribe link.',
    });
  if (contrast(design.style.text, design.style.surface) < 4.5)
    issues.push({ id: null, message: 'The text colour is hard to read on the content colour.' });
  if (renderHtml(design).length > 100_000)
    issues.push({
      id: null,
      message: 'This email is very long. Gmail may cut off the end, so consider making it shorter.',
    });
  return issues;
}

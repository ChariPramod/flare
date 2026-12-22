import type { RichNode, Span } from '../email-builder/design';
import { escapeText, safeLink } from '../email-builder/render';

const plain = (text: string) => text.replace(/\r\n?/g, '\n').trim();

export function splitQuote(text: string | null, written: string | null) {
  const whole = plain(text ?? '');
  const own = plain(written ?? '');
  if (!own) return { own: whole, rest: '' };
  if (!whole.startsWith(own)) return { own, rest: whole && whole !== own ? whole : '' };
  return { own, rest: whole.slice(own.length).trim() };
}

export type TextPart = { text: string; href?: string };

export function linkParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    let address = match[0].replace(/[.,;:!?]+$/, '');
    if (address.endsWith(')') && !address.includes('(')) address = address.slice(0, -1);
    if (!URL.canParse(address)) continue;
    if (match.index > at) parts.push({ text: text.slice(at, match.index) });
    parts.push({ text: address, href: address });
    at = match.index + address.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

const spanText = (spans: Span[]) =>
  spans
    .map(({ text, link }) =>
      link && safeLink(link) && link !== text.trim() ? `${text} (${link})` : text,
    )
    .join('');

export function richToText(nodes: RichNode[]) {
  return nodes
    .map((node) =>
      node.type === 'p'
        ? spanText(node.spans)
        : node.items
            .map((item, index) => `${node.type === 'ol' ? `${index + 1}.` : '-'} ${spanText(item)}`)
            .join('\n'),
    )
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function spanHtml(spans: Span[]) {
  return spans
    .map(({ text, bold, italic, link }) => {
      let html = escapeText(text).replace(/\n/g, '<br>');
      if (italic) html = `<em>${html}</em>`;
      if (bold) html = `<strong>${html}</strong>`;
      const address = link && safeLink(link);
      return address ? `<a href="${escapeText(address)}">${html}</a>` : html;
    })
    .join('');
}

export function richToMail(nodes: RichNode[]) {
  return nodes
    .map((node) =>
      node.type === 'p'
        ? `<p>${spanHtml(node.spans) || '<br>'}</p>`
        : `<${node.type}>${node.items.map((item) => `<li>${spanHtml(item)}</li>`).join('')}</${node.type}>`,
    )
    .join('');
}

export function textToRich(text: string): RichNode[] {
  const whole = plain(text);
  if (!whole) return [];
  return whole
    .split(/\n{2,}/)
    .map((paragraph) => ({ type: 'p' as const, spans: [{ text: paragraph }] }));
}

export const isBlank = (nodes: RichNode[]) => !richToText(nodes);

export function mailTime(value: string, now = new Date()) {
  const at = new Date(value);
  if (at.toDateString() === now.toDateString())
    return at.toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  return at.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

export type Delivery = { tone: 'quiet' | 'amber' | 'red'; title: string; detail?: string };
const deliveries: Record<string, Delivery> = {
  delivered: { tone: 'quiet', title: 'Delivered' },
  opened: { tone: 'quiet', title: 'Opened' },
  clicked: { tone: 'quiet', title: 'Link opened' },
  delivery_delayed: {
    tone: 'amber',
    title: 'Not delivered yet',
    detail: 'The other mail server did not take this email so far.',
  },
  bounced: {
    tone: 'red',
    title: 'This email bounced',
    detail: 'The other mail server refused it, so it did not arrive.',
  },
  complained: {
    tone: 'red',
    title: 'Marked as spam',
    detail: 'This email arrived, and the person who got it reported it as spam.',
  },
  failed: {
    tone: 'red',
    title: 'This email was not sent',
    detail: 'It could not be handed over for delivery.',
  },
  suppressed: {
    tone: 'red',
    title: 'This email was not sent',
    detail: 'The address is on your suppression list.',
  },
  canceled: {
    tone: 'red',
    title: 'This email was not sent',
    detail: 'Somebody canceled it before it left.',
  },
};

export const deliveryOf = (event: string): Delivery =>
  deliveries[event] ?? { tone: 'quiet', title: 'On its way' };

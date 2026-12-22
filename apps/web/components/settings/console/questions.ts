import type { WritableSettings } from '../use-settings';
import type { Operation } from './openapi';

const sends = [
  /^\/emails$/,
  /^\/emails\/batch$/,
  /^\/emails\/resend$/,
  /^\/emails\/[^/]+\/resend$/,
  /^\/emails\/receiving\/[^/]+\/reply$/,
  /^\/broadcasts\/[^/]+\/(send|test|follow-up)$/,
  /^\/templates\/[^/]+\/test$/,
  /^\/invitations\/[^/]+\/resend$/,
  /^\/inboxes\/.+\/(reply|forward|send)$/,
  /^\/v1\/events\/trigger/,
  /^\/workflows\/[^/]+\/runs\/[^/]+\/retry$/,
  /^\/events\/send$/,
  /^\/automations\/[^/]+\/runs\/[^/]+\/retry$/,
  /^\/logs\/[^/]+\/replay$/,
];
const removes = [/\/(erase|cancel|stop|revoke-others|batch\/remove|bulk)$/];

type Sent = { operation: Operation; address: string; body: unknown };

const people = (value: unknown): string[] =>
  [value].flat().filter((one): one is string => typeof one === 'string');

export function recipientsOf(body: unknown): string[] {
  if (Array.isArray(body)) return body.flatMap(recipientsOf);
  if (!body || typeof body !== 'object') return [];
  const { to, cc, bcc } = body as Record<string, unknown>;
  return [...people(to), ...people(cc), ...people(bcc)];
}

export function questionFor(
  { operation, address, body }: Sent,
  { production, mode }: { production: boolean; mode?: WritableSettings['delivery_mode'] },
) {
  const path = address.split('?')[0]!;
  const dry =
    /[?&]dry_run=true/.test(address) ||
    (body && typeof body === 'object' && 'dry_run' in body && body.dry_run === true);
  if (operation.method === 'GET' || dry) return undefined;
  const reasons: string[] = [];
  const mails =
    operation.method === 'POST' &&
    sends.some((pattern) => pattern.test(path)) &&
    mode !== 'capture';
  if (mails) {
    const to = recipientsOf(body);
    const named = to.slice(0, 3).join(', ');
    reasons.push(
      mode === 'redirect'
        ? 'It sends email, to the one address this environment redirects to.'
        : to.length
          ? `It sends real email to ${named}${to.length > 3 ? ` and ${to.length - 3} more` : ''}.`
          : 'It can send email to real people.',
    );
  }
  const deletes = operation.method === 'DELETE' || removes.some((pattern) => pattern.test(path));
  if (deletes) reasons.push('It deletes or stops something, and that may not be undone.');
  if (production) reasons.push('It runs in Production.');
  if (!reasons.length) return undefined;
  return { reasons, danger: deletes || (production && mails) };
}

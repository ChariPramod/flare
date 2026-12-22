import type { Tone } from '../ds/badge';

export type TrialResult = {
  status: 'accepted' | 'failed' | 'queued' | 'suppressed';
  message_id: string | null;
  email_id: string | null;
  response: { status: number; body: unknown; duration_ms: number } | null;
  error: { code: string; message: string } | null;
};

const targets: Record<string, { label: string; placeholder: string; help?: string }> = {
  email: { label: 'Email address', placeholder: 'you@yourcompany.com' },
  sms: {
    label: 'Phone number',
    placeholder: '+2250102030405',
    help: 'With the country code. Your provider may charge for the message.',
  },
  push: {
    label: 'Device token',
    placeholder: '740f4707bebcf74f…',
    help: 'The token of one device, as your app gets it from Apple.',
  },
  chat: {
    label: 'Webhook address',
    placeholder: 'https://hooks.slack.com/services/…',
    help: 'The message appears in the channel of this address, for everyone in it.',
  },
};
export const targetOf = (channel: string) =>
  targets[channel] ?? { label: 'Address', placeholder: '' };
export const addressRefusal = (status: number, { message, hint }: Record<string, unknown>) =>
  status === 422 && String(message).includes('`to`') ? String(hint ?? message) : undefined;
export const canTest = (channel: string) => channel in targets;

function reasonOf(body: unknown): string | undefined {
  if (typeof body === 'string')
    return body.length <= 200 && !body.trim().startsWith('<')
      ? body.trim() || undefined
      : undefined;
  if (!body || typeof body !== 'object') return undefined;
  const { message, reason, error } = body as Record<string, unknown>;
  return reasonOf(message) ?? reasonOf(reason) ?? reasonOf(error);
}

export function outcomeOf(
  { status, error, response }: TrialResult,
  name: string,
): { tone: Tone; title: string; text?: string; credentials?: boolean } {
  if (status === 'accepted')
    return {
      tone: 'sage',
      title: `${name} accepted the message`,
      text: 'The integration works. Check that the message arrived too.',
    };
  if (status === 'queued')
    return {
      tone: 'sage',
      title: 'Flare accepted the email',
      text: 'It is on its way. Open it to see if it was delivered.',
    };
  if (status === 'suppressed')
    return {
      tone: 'amber',
      title: 'Not sent, this address is suppressed',
      text: 'It bounced or complained before, or someone added it by hand. Test with another address, or remove it from the suppressions.',
    };
  if (error?.code === 'outcome_unknown')
    return {
      tone: 'amber',
      title: `The answer of ${name} got lost`,
      text: 'The message may have arrived. Check that before you send another one.',
    };
  const reason = reasonOf(response?.body);
  return {
    tone: 'red',
    title:
      error?.code === 'provider_refused'
        ? `${name} refused the message`
        : 'The message was not sent',
    text: reason ? `${name} says: ${reason}` : error?.message,
    credentials:
      response?.status === 401 || response?.status === 403 || error?.code === 'invalid_credentials',
  };
}

import { useApi } from '../../lib/api';

export type WritableSettings = {
  delivery_mode: 'live' | 'capture' | 'redirect';
  redirect_to: string | null;
  default_from: string | null;
  default_reply_to: string | null;
  store_content: boolean;
  content_retention_days: number | null;
  log_bodies: boolean;
  log_retention_days: number | null;
};
export type ApiFacts = {
  url: string;
  region: string | null;
  requests_per_second: number;
  burst: number;
  max_request_bytes: number;
  max_email_bytes?: number;
  max_attachment_bytes?: number;
  log_retention_days: number;
};
export type SmtpFacts = {
  host: string;
  port: number;
  tls: 'none' | 'starttls' | 'implicit';
  username: string;
  max_recipients: number;
  max_message_bytes?: number;
};
export type EnvironmentSettings = WritableSettings & {
  organization: { id: string; name: string };
  environment: { id: string; name: string; production: boolean };
  api: ApiFacts;
  smtp: SmtpFacts | null;
};

export const writableKeys = [
  'delivery_mode',
  'redirect_to',
  'default_from',
  'default_reply_to',
  'store_content',
  'content_retention_days',
  'log_bodies',
  'log_retention_days',
] as const satisfies (keyof WritableSettings)[];

export const useSettings = () => useApi<EnvironmentSettings>('platform/settings');

export function pickSettings(settings: Partial<WritableSettings>): Partial<WritableSettings> {
  return Object.fromEntries(
    writableKeys.filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]]),
  );
}

export function changesBetween<T extends object>(before: T, after: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(after).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof T]),
    ),
  ) as Partial<T>;
}

export function errorsByField<K extends string>(error: unknown, fields: readonly K[]) {
  if (!error) return { fields: {} as Partial<Record<K, string>>, rest: undefined };
  const text = error instanceof Error ? error.message : String(error);
  const named = [...text.matchAll(/`([a-z_]+)`/g)].map((match) => match[1]);
  const field =
    fields.find((name) => named.includes(name)) ??
    fields.find((name) => name === 'default_from' && /domain is not verified/.test(text)) ??
    (fields.length === 1 && fields[0]);
  const words = /^The `\S+` domain is not verified\./.test(text)
    ? `${text.split('. ')[0]}. Verify it on the Domains page first.`
    : text;
  return field
    ? {
        fields: { [field]: words.replaceAll('`', '') } as Partial<Record<K, string>>,
        rest: undefined,
      }
    : { fields: {} as Partial<Record<K, string>>, rest: error };
}

export const viewerReason = 'You can look at this. An editor, admin or owner can change it.';
export const mayWrite = (role: string) => role !== 'viewer';
export const mayManage = (role: string) => role === 'owner' || role === 'admin';

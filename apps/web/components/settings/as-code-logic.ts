import { contentWarnings, logWarnings, maxContentDays } from './retention';
import {
  changesBetween,
  pickSettings,
  writableKeys,
  type EnvironmentSettings,
  type WritableSettings,
} from './use-settings';

export const settingNames: Record<keyof WritableSettings, string> = {
  delivery_mode: 'Delivery mode',
  redirect_to: 'Redirect address',
  default_from: 'Default sender',
  default_reply_to: 'Default reply address',
  store_content: 'Keep email content',
  content_retention_days: 'Delete email content after',
  log_bodies: 'Keep request bodies in logs',
  log_retention_days: 'Delete logs after',
};

export function settingValue(value: unknown) {
  if (value === null || value === undefined) return 'Not set';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return value === 1 ? '1 day' : `${value} days`;
  return String(value);
}

export type Checked = { value?: Partial<WritableSettings>; problems: string[] };

const isText = (value: unknown) => value === null || typeof value === 'string';
const isDays = (value: unknown, max: number) =>
  value === null ||
  (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max);

export function checkSettings(text: string, current: EnvironmentSettings): Checked {
  let given: unknown;
  try {
    given = JSON.parse(text);
  } catch {
    return { problems: ['This is not valid JSON yet.'] };
  }
  if (!given || typeof given !== 'object' || Array.isArray(given))
    return { problems: ['Write one object, with the settings between { and }.'] };
  const known = Object.keys(pickSettings(current));
  const value = given as Partial<WritableSettings>;
  const longest = current.api?.log_retention_days ?? maxContentDays;
  const problems = Object.keys(value)
    .filter((key) => !known.includes(key))
    .map((key) => `${key} is not a setting. Use ${known.join(', ')}.`);
  const refuse = (key: keyof WritableSettings, fine: boolean, rule: string) => {
    if (key in value && !fine) problems.push(`${key} ${rule}`);
  };
  refuse(
    'delivery_mode',
    ['live', 'capture', 'redirect'].includes(value.delivery_mode as string),
    'has to be "live", "capture" or "redirect".',
  );
  for (const key of ['redirect_to', 'default_from', 'default_reply_to'] as const)
    refuse(key, isText(value[key]), 'has to be an address between quotes, or null.');
  for (const key of ['store_content', 'log_bodies'] as const)
    refuse(key, typeof value[key] === 'boolean', 'has to be true or false.');
  refuse(
    'content_retention_days',
    isDays(value.content_retention_days, maxContentDays),
    `has to be a whole number from 1 to ${maxContentDays}, or null to keep content.`,
  );
  refuse(
    'log_retention_days',
    isDays(value.log_retention_days, longest),
    `has to be a whole number from 1 to ${longest}, or null for the longest time.`,
  );
  if ((value.delivery_mode ?? current.delivery_mode) === 'redirect') {
    const to = 'redirect_to' in value ? value.redirect_to : current.redirect_to;
    if (!to) problems.push('redirect_to needs an address when delivery_mode is "redirect".');
  }
  return problems.length ? { problems } : { value, problems };
}

export type Difference = { key: keyof WritableSettings; now: unknown; next: unknown };

export function differences(
  current: Partial<WritableSettings>,
  next: Partial<WritableSettings>,
): Difference[] {
  const changes = changesBetween(current, next);
  return writableKeys
    .filter((key) => key in changes)
    .map((key) => ({ key, now: current[key], next: changes[key] }));
}

export function applyWarnings(current: EnvironmentSettings, next: Partial<WritableSettings>) {
  const after = { ...current, ...next };
  const live = current.delivery_mode !== 'live' && after.delivery_mode === 'live';
  return [
    ...(live ? ['Emails start to reach their real recipients.'] : []),
    ...contentWarnings(current, after),
    ...(current.api ? logWarnings(current, after, current.api.log_retention_days) : []),
  ];
}

export const settingsText = (settings: Partial<WritableSettings>) =>
  JSON.stringify(pickSettings(settings), null, 2);

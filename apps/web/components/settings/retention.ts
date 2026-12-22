import type { WritableSettings } from './use-settings';

export const contentPresets = [7, 30, 90, 180, 365];
export const logPresets = [1, 3, 7, 14, 30, 60, 90, 180, 365];
export const maxContentDays = 3650;

export const daysText = (days: number) => (days === 1 ? '1 day' : `${days} days`);

type Content = Pick<WritableSettings, 'store_content' | 'content_retention_days'>;
type Logs = Pick<WritableSettings, 'log_bodies' | 'log_retention_days'>;

const shorter = (before: number | null, after: number | null) =>
  after !== null && (before === null || after < before);

export function contentWarnings(before: Content, after: Content): string[] {
  const warnings: string[] = [];
  if (before.store_content && !after.store_content)
    warnings.push(
      'New emails still go out. Once one has left, its content is deleted: nobody can read it here or send it again. Emails you sent before are not touched.',
    );
  if (shorter(before.content_retention_days, after.content_retention_days))
    warnings.push(
      `The content of every email older than ${daysText(after.content_retention_days!)} is deleted within minutes, for good.`,
    );
  return warnings;
}

export function logWarnings(before: Logs, after: Logs, longest: number): string[] {
  const warnings: string[] = [];
  if (before.log_bodies && !after.log_bodies)
    warnings.push(
      'New requests are logged without their body and their answer, so nobody can look them up or send them again from a log. Logs written before keep theirs.',
    );
  if (shorter(before.log_retention_days ?? longest, after.log_retention_days ?? longest))
    warnings.push(
      `Every log older than ${daysText(after.log_retention_days!)} is deleted within minutes, for good.`,
    );
  return warnings;
}

export function contentRule({ store_content: kept, content_retention_days: days }: Content) {
  if (!kept) return 'Deleted as soon as the email has left.';
  return days === null
    ? 'Kept until you choose a number of days.'
    : `Deleted after ${daysText(days)}.`;
}

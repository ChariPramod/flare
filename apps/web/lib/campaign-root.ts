import type { Utm } from './campaign-links';
import type { SavedVersion, Counts } from './campaign-report';

export type WaitingReason = 'limit' | 'pause' | 'approval' | 'problem';
export type Waiting = { reason: WaitingReason; message: string; retry_at: string | null };
export type Author = { id: string; name: string | null; type: 'person' | 'api_key' };
export type FollowUpWhen = 'not_opened' | 'not_clicked';
type Rate = 'delivery_rate' | 'open_rate' | 'click_rate';
export type CampaignLine = {
  id: string;
  name: string;
  subject: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  scheduled_at: string | null;
  started_at: string | null;
  template_id: string;
  template_version: number;
  audience_id: string | null;
  audience: { segment: { id: string; name: string } | null };
  waiting: Waiting | null;
  created_by: Author | null;
  variants: SavedVersion[];
  results: (Counts & Record<Rate, number | null>) | null;
};
export type RootCampaign = {
  id: string;
  name: string;
  subject: string | null;
  waiting: Waiting | null;
  created_by: Author | null;
  utm: Utm | null;
  follow_up: { broadcast_id: string; when: FollowUpWhen } | null;
};
export type SendCheck = { id: string; severity: string; title: string; fix: string };

const waitingTitles: Record<WaitingReason, string> = {
  limit: 'Waiting: the sending limit is reached',
  pause: 'Waiting: sending is paused for your workspace',
  approval: 'Waiting: campaigns are not approved for your workspace yet',
  problem: 'Waiting: something needs to be fixed first',
};

export const inPlainWords = (text: string) =>
  text
    .replaceAll('`', '')
    .replaceAll(/\bbroadcast/g, 'campaign')
    .replaceAll(/\bBroadcast/g, 'Campaign')
    .replaceAll(/\borganization\b/g, 'workspace');

export function waitingText(
  { reason, message, retry_at }: Waiting,
  moment: (value: string) => string,
  now = Date.now(),
) {
  const soon = retry_at !== null && Date.parse(retry_at) - now < 60_000;
  const verb = reason === 'limit' ? 'It goes on by itself' : 'We try again';
  return {
    title: waitingTitles[reason] ?? waitingTitles.problem,
    message: inPlainWords(message),
    next: retry_at ? `${verb} ${soon ? 'in a moment' : moment(retry_at)}.` : '',
  };
}

export const authorName = ({ name, type }: Author) =>
  name ?? (type === 'api_key' ? 'An API key' : 'Someone who left');

const lasting = ['unverified_domain', 'deleted_audience', 'missing_unsubscribe_link', 'refused'];
export const canPass = (checks: SendCheck[]) => checks.every(({ id }) => !lasting.includes(id));

export function readChecks(status: number, body: Record<string, unknown>): SendCheck[] {
  if (status === 403 || status === 422)
    return [
      {
        id: 'refused',
        severity: 'high',
        title: inPlainWords(String(body.message ?? 'This campaign cannot go out yet.')),
        fix: inPlainWords(String(body.hint ?? '')),
      },
    ];
  if (body.name !== 'campaign_not_ready' || !Array.isArray(body.checks)) return [];
  return (body.checks as SendCheck[])
    .filter(({ severity }) => severity === 'high')
    .map((check) => ({
      ...check,
      title: inPlainWords(check.title),
      fix: inPlainWords(check.fix),
    }));
}

export type CampaignBulk = 'duplicate' | 'cancel' | 'delete';
type BulkAnswer = { data: { id: string; error?: { message: string } }[] };
type Call = <T>(path: string, method: string, body: unknown) => Promise<T>;
const step = 100;

export const bulkTakes = (action: CampaignBulk, status: string) =>
  action === 'duplicate' ||
  (action === 'delete' ? status === 'draft' : ['scheduled', 'queued', 'waiting'].includes(status));

export async function runCampaignBulk(action: CampaignBulk, ids: string[], call: Call) {
  const errors: string[] = [];
  let done = 0;
  for (let from = 0; from < ids.length; from += step) {
    const { data } = await call<BulkAnswer>('platform/broadcasts/bulk', 'POST', {
      action,
      ids: ids.slice(from, from + step),
    });
    for (const { error } of data) {
      if (error) errors.push(inPlainWords(error.message));
      else done += 1;
    }
  }
  return { done, errors };
}

export type Compared = { value: number; average: number | null; difference: number | null };
export type Comparison = {
  compared_with: number;
  delivery_rate: Compared;
  open_rate: Compared;
  click_rate: Compared;
  bounce_rate: Compared;
  unsubscribe_rate: Compared;
};
export function averagesOf(comparison?: Comparison) {
  if (!comparison?.compared_with) return {};
  const average = ({ average }: Compared) => (average === null ? undefined : average * 100);
  return {
    delivered: average(comparison.delivery_rate),
    opened: average(comparison.open_rate),
    clicked: average(comparison.click_rate),
    bounced: average(comparison.bounce_rate),
    unsubscribed: average(comparison.unsubscribe_rate),
  };
}

export type Devices = {
  opened: number;
  clicked: number;
  machine_opened: number;
  machine_clicked: number;
  devices: { device: string; opened: number; clicked: number }[];
  clients: { client: string; opened: number; clicked: number }[];
};

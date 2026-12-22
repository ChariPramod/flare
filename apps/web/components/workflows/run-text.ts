import type { Tone } from '../ds/badge';
import type { DotTone } from '../ds/status-dot';
import { momentText } from '../campaign-model';

export type StepError = {
  code: string;
  message: string;
  field?: string | null;
  variable?: string | null;
};
export type RunStep = {
  id: string;
  name: string;
  type: string;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  resumes_at?: string | null;
  output: Record<string, unknown> | null;
  error: StepError | null;
  email_id?: string | null;
};
export type RunSummary = {
  id: string;
  workflow_id: string;
  subscriber_id: string;
  transaction_id: string;
  status: string;
  status_reason: string | null;
  error: StepError | string | null;
  next_step_at: string | null;
  created_at: string;
  completed_at: string | null;
};
export type RunDetail = RunSummary & {
  payload: Record<string, unknown>;
  overrides: Record<string, unknown>;
  context: Record<string, unknown>;
  merged_into: string | null;
  trigger_id?: string | null;
  log_id?: string | null;
  steps: RunStep[];
};

export const runStatuses = ['running', 'completed', 'failed', 'cancelled'] as const;

const sentence = (text: string) => {
  const plain = text.replaceAll('_', ' ');
  return plain.charAt(0).toUpperCase() + plain.slice(1);
};

const runs: Record<string, { tone: Tone; text: string }> = {
  running: { tone: 'blue', text: 'Running' },
  completed: { tone: 'sage', text: 'Completed' },
  failed: { tone: 'red', text: 'Failed' },
  cancelled: { tone: 'neutral', text: 'Cancelled' },
  skipped: { tone: 'neutral', text: 'Skipped' },
  quota_exceeded: { tone: 'amber', text: 'Over the limit' },
};

export function runStatus({ status, next_step_at }: Pick<RunSummary, 'status' | 'next_step_at'>) {
  if (status === 'running' && next_step_at && Date.parse(next_step_at) > Date.now())
    return { tone: 'amber' as Tone, text: 'Waiting' };
  return runs[status] ?? { tone: 'neutral' as Tone, text: sentence(status) };
}

const steps: Record<string, { tone: DotTone; text: string }> = {
  pending: { tone: 'faint', text: 'Not started' },
  running: { tone: 'blue', text: 'Running now' },
  waiting: { tone: 'amber', text: 'Waiting' },
  completed: { tone: 'sage', text: 'Done' },
  failed: { tone: 'red', text: 'Failed' },
  merged: { tone: 'faint', text: 'Joined another run' },
  skipped: { tone: 'faint', text: 'Skipped' },
  cancelled: { tone: 'faint', text: 'Cancelled' },
};
export const stepTone = (status: string): DotTone => steps[status]?.tone ?? 'faint';

const reasons: Record<string, string> = {
  condition: 'its condition was not met',
  preference: 'this person turned the channel off',
  no_email_address: 'this person has no email address',
  no_phone_number: 'this person has no phone number',
  no_device_token: 'this person has no device for push messages',
  no_chat_address: 'there is no chat address to write to',
  subscriber_deleted: 'this person was deleted',
  throttled: 'this person already got the most you allow',
};
export function reasonText(reason: unknown) {
  if (typeof reason !== 'string' || !reason) return undefined;
  return reasons[reason] ?? sentence(reason).toLowerCase();
}

const list = (value: unknown) =>
  Array.isArray(value) ? value.filter((item) => typeof item === 'string').join(', ') : '';

function outcome({ type, output }: RunStep) {
  if (!output) return 'Done';
  if (type === 'email') {
    const to = list(output.to);
    const subject = typeof output.subject === 'string' ? output.subject : '';
    return `Sent${to ? ` to ${to}` : ''}${subject ? `: ${subject}` : ''}`;
  }
  if (type === 'in_app') return 'Put in their inbox';
  if (type === 'digest' && typeof output.event_count === 'number')
    return `Collected ${output.event_count} ${output.event_count === 1 ? 'event' : 'events'}`;
  if (type === 'throttle' && typeof output.count === 'number')
    return `Number ${output.count} of ${String(output.threshold)} allowed`;
  if (type === 'http_request' && output.status !== undefined)
    return `Answered ${String(output.status)}${typeof output.duration_ms === 'number' ? ` in ${output.duration_ms} ms` : ''}`;
  return 'Done';
}

const upcoming = (value: string, now: Date) => {
  const text = momentText(value, now);
  return Date.parse(value) <= now.getTime() ? 'any moment now' : text;
};

export function stepText(step: RunStep, over = false, now = new Date()) {
  if (step.status === 'completed') return outcome(step);
  if (step.status === 'skipped') {
    const reason = reasonText(step.output?.reason);
    return reason ? `Skipped, because ${reason}` : 'Skipped';
  }
  if (step.status === 'waiting') {
    const next = step.resumes_at ? upcoming(step.resumes_at, now) : undefined;
    if (step.error) return next ? `Tries again ${next}` : 'Tries again soon';
    return next ? `Continues ${next}` : 'Waiting';
  }
  if (step.status === 'pending' && over) return 'Not reached';
  return steps[step.status]?.text ?? sentence(step.status);
}

export function errorOf(error: RunSummary['error']) {
  if (!error) return undefined;
  return typeof error === 'string' ? { code: '', message: error } : error;
}

export function fixFor({ code }: StepError, step?: string) {
  const where = step ? `the step “${step}”` : 'the step';
  const fixes: Record<string, string> = {
    sender_missing: `Set the “From” address of ${where}.`,
    integration_missing: 'Connect a provider for this channel under Integrations.',
    domain_not_verified: 'Verify the sending domain under Domains.',
    invalid_condition: `Correct the condition of ${where}.`,
    invalid_step: `Complete the settings of ${where}.`,
    request_failed: 'Check that the address answers, then retry the run.',
  };
  return fixes[code];
}

const removed = /^deleted-[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/;
export const isDeleted = (subscriber: string) => removed.test(subscriber);
export const runPerson = ({ subscriber_id }: Pick<RunSummary, 'subscriber_id'>) =>
  isDeleted(subscriber_id) ? 'a deleted person' : subscriber_id;
export const personTitle = ({ subscriber_id }: Pick<RunSummary, 'subscriber_id'>) =>
  isDeleted(subscriber_id) ? 'Deleted person' : subscriber_id;

export const isOver = (status: string) => status !== 'running' && status !== 'queued';
const month = 30 * 86_400_000;
export const canRetry = (
  run: Pick<RunSummary, 'status' | 'completed_at'> & { subscriber_id?: string },
  now = Date.now(),
) =>
  run.status === 'failed' &&
  !isDeleted(run.subscriber_id ?? '') &&
  (!run.completed_at || now - Date.parse(run.completed_at) < month);

export function lasted(from: string | null, to: string | null) {
  if (!from || !to) return undefined;
  const ms = Math.max(0, Date.parse(to) - Date.parse(from));
  if (ms < 1000) return `${ms} ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  if (seconds < 86_400)
    return `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`;
  return `${Math.round(seconds / 86_400)} days`;
}

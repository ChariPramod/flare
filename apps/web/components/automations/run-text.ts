import { momentText } from '../campaign-model';
import {
  canRetry,
  stepText as usualText,
  type RunStep,
  type StepError,
} from '../workflows/run-text';
import type { Definition } from './sequence';

export type RunRecord = { id: string; automation_id: string; definition: Definition };
export type RunRow = {
  id: string;
  contact: { id: string | null; email: string | null };
  status: string;
  current_step: string | null;
  next_step_at: string | null;
  created_at: string;
  error: string | null;
};
export const runsPath = (automation: string) =>
  `platform/automations/${encodeURIComponent(automation)}/runs`;
export type AutomationRun = {
  id: string;
  status: string;
  status_reason?: string | null;
  error: string | null;
  created_at: string;
  completed_at: string | null;
  next_step_at: string | null;
  revision: number;
  retry_of: string | null;
  contact: { id: string | null; email: string | null };
  event: { id: string | null; name: string; payload: Record<string, unknown> };
  steps: {
    key: string;
    name?: string;
    type: string;
    status: string;
    started_at: string | null;
    completed_at: string | null;
    resumes_at?: string | null;
    output: Record<string, unknown> | null;
    error: StepError | null;
  }[];
};

export const ownType = (type: string) => (type === 'delay' ? 'wait' : type);

const passing = ['internal_error', 'webhook_failed'];
export const canStartAgain = (run: AutomationRun, now = Date.now()) =>
  canRetry(run, now) &&
  passing.includes(run.status_reason ?? '') &&
  !run.steps.some(({ output }) => output?.email_id);

export const refusals: Record<string, string> = {
  unsubscribed: 'this contact unsubscribed',
  topic_unsubscribed: 'this contact left the topic',
  suppressed: 'this address is on the suppression list',
};

export function stepText(step: RunStep, over = false, now = new Date(), awaited?: string) {
  const { type, status, output } = step;
  if (type === 'wait_for_event' && status === 'waiting' && awaited)
    return step.resumes_at
      ? `Goes on when ${awaited} arrives. Time is up ${momentText(step.resumes_at, now)}`
      : `Goes on when ${awaited} arrives`;
  if (status === 'skipped' && !step.started_at) return 'Not on this path';
  const reason = refusals[String(output?.reason)];
  if (reason) return `Skipped, because ${reason}`;
  if (status === 'completed') {
    if (type === 'send_email')
      return typeof output?.to === 'string' ? `Sent to ${output.to}` : 'Sent';
    if (type === 'condition')
      return output?.condition_met ? 'The answer was yes' : 'The answer was no';
    if (type === 'wait_for_event') return output?.received === false ? 'Time was up' : 'It arrived';
  }
  return usualText(step, over, now);
}

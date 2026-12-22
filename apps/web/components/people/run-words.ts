import { hrefOf } from '../../lib/connections';
import { connectHref } from '../workflows/readiness';
import { stepText, type RunDetail, type RunStep } from '../workflows/run-text';
import { isMessage, kindName } from '../workflows/steps';

export const preferenceSource: Record<string, string> = {
  'subscriber workflow': 'their own choice for this workflow',
  'subscriber global': 'their own choice for every workflow',
  'workflow preference': 'the setting of the workflow',
  'code default': 'the setting of the workflow',
  'system default': 'the usual setting',
};

type Ended = Pick<RunDetail, 'status' | 'status_reason'>;
type Choice = { source?: string } | undefined;

export function whyText(step: RunStep, run: Ended) {
  const over = run.status !== 'running';
  if (step.status === 'merged')
    return 'Joined an earlier digest, which sends one message for all of its events';
  if (step.status !== 'skipped') return stepText(step, over);
  const reason = step.output?.reason;
  if (reason === 'preference') {
    const source = preferenceSource[(step.output?.preference as Choice)?.source ?? ''];
    return `Skipped, because ${kindName(step.type)} is off for this person${source ? `: ${source}` : ''}`;
  }
  if (reason === 'condition') return 'Skipped, because its skip condition was true';
  if (reason) return stepText(step, over);
  if (run.status_reason === 'merged') return 'Not needed, the earlier digest sends it';
  if (run.status_reason === 'throttled') return 'Not reached, the throttle ended this run';
  return 'Not reached, the run ended before this step';
}

export type Way = { label: string; href: string };

const providerCodes = /^(integration_missing|invalid_credentials|provider_\w+)$/;
const stepCodes =
  /^(invalid_step|invalid_condition|invalid_setting|render_failed|request_failed|sender_missing)$/;
const profileReasons = /^(no_(email|chat)_address|no_phone_number|no_device_token|invalid_\w+)$/;

export function waysOut(run: RunDetail): Way[] {
  const ways = new Map<string, Way>();
  const add = (label: string, href: string) => ways.set(href, { label, href });
  const profile = hrefOf('subscriber', { id: run.subscriber_id });
  for (const { id, name, type, status, output, error } of run.steps) {
    const reason = status === 'skipped' ? String(output?.reason ?? '') : '';
    const source = (output?.preference as Choice)?.source ?? '';
    const code = error?.code ?? '';
    const kind = kindName(type);
    if (profileReasons.test(reason)) add('Complete their profile', profile);
    if (reason === 'preference' && source.startsWith('subscriber'))
      add('See their preferences', profile);
    if (providerCodes.test(code))
      add(
        code === 'integration_missing'
          ? `Connect a provider for ${kind}`
          : `Check the provider for ${kind}`,
        connectHref(type),
      );
    if (code === 'domain_not_verified') add('Open domains', '/domains');
    if (stepCodes.test(code))
      add(
        `Open the step “${name}”`,
        `${hrefOf('workflow', { id: run.workflow_id })}?${new URLSearchParams({ step: id })}`,
      );
  }
  if (run.merged_into)
    add(
      'Open the run that sends the digest',
      hrefOf('workflow-run', { id: run.merged_into, parent_id: run.workflow_id }),
    );
  return [...ways.values()];
}

const names = (steps: RunStep[]) =>
  new Intl.ListFormat('en').format([...new Set(steps.map(({ type }) => kindName(type)))]);

export function summarize(run: RunDetail) {
  if (run.status_reason === 'merged')
    return 'This event joined a digest that was already collecting. That run sends the message.';
  const messages = run.steps.filter(({ type }) => isMessage(type));
  const sent = messages.filter(({ status }) => status === 'completed');
  const missed = messages.filter(({ status }) =>
    ['skipped', 'failed', 'cancelled'].includes(status),
  );
  if (!messages.length) return 'This workflow has no step that writes to the person.';
  if (sent.length && missed.length) return `Sent: ${names(sent)}. Not sent: ${names(missed)}.`;
  if (missed.length) return `Not sent: ${names(missed)}.`;
  if (run.status === 'running')
    return sent.length ? `Sent so far: ${names(sent)}.` : 'Nothing was sent yet.';
  return sent.length ? `Sent: ${names(sent)}.` : 'Nothing was sent.';
}

import type { WorkflowRow } from '../../lib/api';
import { isEmptyLogic } from '../workflows/condition';
import { kindName } from '../workflows/steps';
import type { Integration } from './providers';

export type Dependent = { id: string; name: string };

export function dependents(channel: string, workflows: WorkflowRow[]): Dependent[] {
  return workflows
    .filter(
      ({ definition }) =>
        definition.active &&
        definition.steps.some(
          ({ type, controlValues }) =>
            type === channel && !(channel === 'email' && controlValues.from),
        ),
    )
    .map(({ identifier, definition }) => ({ id: identifier, name: definition.name }));
}

export const inOrder = (channel: string, rows: Integration[]) =>
  rows
    .filter((row) => row.active && row.channel === channel)
    .toSorted(
      (one, other) =>
        Number(other.is_primary) - Number(one.is_primary) ||
        one.priority - other.priority ||
        one.created_at.localeCompare(other.created_at) ||
        one.id.localeCompare(other.id),
    );

export const count = (amount: number, one: string) => `${amount} ${one}${amount === 1 ? '' : 's'}`;

export function lastResult({
  last_used_at,
  last_error,
  sent_30d = 0,
  failed_30d = 0,
}: Integration) {
  if (!last_used_at) return 'Not used by a workflow yet.';
  const counts = `${count(sent_30d, 'message')} sent and ${failed_30d} failed in 30 days.`;
  return last_error ? `The last message failed. ${counts}` : counts;
}

export function withoutIt(row: Integration, rows: Integration[], used: Dependent[]) {
  const kind = kindName(row.channel);
  if (!row.active) return { stops: false, text: 'It is switched off, so no message uses it now.' };
  if (!used.length)
    return { stops: false, text: `No active workflow needs it, so nothing changes.` };
  if (row.channel === 'in_app')
    return { stops: false, text: 'In-app messages do not need a provider, so they still arrive.' };
  const left = inOrder(row.channel, rows).filter(({ id }) => id !== row.id);
  const catchAll = left.find(({ conditions }) => isEmptyLogic(conditions));
  const steps = `${kind} steps in ${count(used.length, 'workflow')}`;
  if (catchAll) return { stops: false, text: `The ${steps} go through ${left[0]!.name} instead.` };
  if (left.length)
    return {
      stops: true,
      text: `The ${steps} fail for everyone the condition of ${left[0]!.name} does not let through.`,
    };
  return { stops: true, text: `The ${steps} fail, because no other ${kind} provider is active.` };
}

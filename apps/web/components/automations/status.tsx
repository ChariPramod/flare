import { StatusPill } from '../ds/badge';
import type { Automation } from './use-automation-draft';

export function AutomationStatus({
  automation: { enabled, draining },
}: {
  automation: Pick<Automation, 'enabled' | 'draining'>;
}) {
  if (enabled) return <StatusPill tone="sage">Active</StatusPill>;
  return draining ? (
    <StatusPill tone="amber">Stopping</StatusPill>
  ) : (
    <StatusPill tone="neutral">Paused</StatusPill>
  );
}

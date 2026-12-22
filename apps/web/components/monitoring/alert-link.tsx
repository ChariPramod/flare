'use client';
import { TextLink } from '../ds/text-link';
import type { Rule } from './alerts';

export const newRuleHref = (metric: string) => `/alerts?create=rule&metric=${metric}`;

export function AlertLink({
  metric,
  rules = [],
  writable,
}: {
  metric: string;
  rules?: Rule[];
  writable: boolean;
}) {
  const rule = rules.find((one) => one.metric === metric && one.enabled);
  if (rule)
    return (
      <TextLink href={`/alerts?rule=${rule.id}`} arrow>
        An alert watches this
      </TextLink>
    );
  return writable ? (
    <TextLink href={newRuleHref(metric)} arrow>
      Tell me when this rises
    </TextLink>
  ) : null;
}

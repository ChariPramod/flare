'use client';
import { SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { useAction, useApi, type Session } from '../../lib/api';
import { Button, IconButton } from '../ds/button';
import { EmptyState } from '../ds/empty-state';
import { SectionCard } from '../ds/page-layout';
import { ProblemBanner } from '../sending-parts';
import { alertIcons } from './alert-list';
import { measures, readyRule, ruleText, withoutRule, type Rule } from './alerts';
import styles from './ready-rules.module.css';

export function ReadyRules({
  rules,
  onChange,
}: {
  rules: Rule[];
  onChange: (metric: string) => void;
}) {
  const email = useApi<Session>('session').data?.user.email;
  const missing = withoutRule(rules);
  return (
    <SectionCard
      title="Ready-made rules"
      description={
        missing.length
          ? `One press switches a rule on${email ? ` and emails ${email}` : ''}. You can change it later.`
          : undefined
      }
      data-tour="alerts-ready"
    >
      {missing.length ? (
        <ul className={styles.list}>
          {missing.map((metric) => (
            <ReadyRow key={metric} metric={metric} email={email} onChange={onChange} />
          ))}
        </ul>
      ) : (
        <EmptyState size="compact" title="Everything is watched">
          Each measure has at least one rule.
        </EmptyState>
      )}
    </SectionCard>
  );
}

function ReadyRow({
  metric,
  email,
  onChange,
}: {
  metric: string;
  email?: string;
  onChange: (metric: string) => void;
}) {
  const { label } = measures[metric]!;
  const { unit, ...rule } = readyRule(metric);
  const { window, rate } = measures[metric]!;
  const save = useAction('platform/alerts/rules', 'POST', false, {
    successMessage: `Flare now watches: ${label.toLowerCase()}`,
  });
  const Icon = alertIcons[metric] ?? TriangleAlert;
  const text = ruleText({ ...rule, unit });
  return (
    <li>
      <span className={styles.icon} aria-hidden="true">
        <Icon size={16} />
      </span>
      <span className={styles.words}>
        <strong>{label}</strong>
        <span>{text.replace(`${label} reaches`, 'At')}</span>
      </span>
      <span className={styles.actions}>
        <IconButton
          size="sm"
          label={`Change “${label}” before you switch it on`}
          onClick={() => onChange(metric)}
        >
          <SlidersHorizontal size={16} aria-hidden="true" />
        </IconButton>
        <Button
          size="sm"
          variant="outline"
          aria-label={`Switch on: ${label}`}
          loading={save.isPending}
          onClick={() =>
            save.mutate({
              metric,
              threshold: rule.threshold,
              ...(window && { window_minutes: window }),
              ...(rate && { minimum_sent: rule.minimum_sent }),
              emails: email ? [email] : [],
              enabled: true,
            })
          }
        >
          Switch on
        </Button>
      </span>
      {save.error && <ProblemBanner title="The rule was not switched on" error={save.error} />}
    </li>
  );
}

'use client';
import { Fragment } from 'react';
import Link from 'next/link';
import {
  ChevronRight,
  Clock,
  Hourglass,
  Mail,
  SlidersHorizontal,
  Split,
  UserPlus,
  Workflow,
  Zap,
} from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, useApi, type Session } from '../../../lib/api';
import { useQuiet, type AutomationRow } from './data';
import { firstSteps, plural } from './numbers';
import { Switch } from '../../ds/switch';
import { More, QuerySection } from './parts';
import type { SectionProps } from './types';
import styles from './sections.module.css';

const icons = { send_email: Mail, wait: Clock, wait_for_event: Hourglass, condition: Split };
const limit = 6;

export function AutomationsSection({ id, writable }: SectionProps) {
  const query = useQuiet<AutomationRow[]>('automations');
  const session = useApi<Session>('session');
  const editable = writable && session.data?.principal.production === false;
  return (
    <QuerySection
      query={query}
      label="Active"
      empty="No automations yet"
      isEmpty={(rows) => !rows.length}
      note={(rows) => `${rows.filter((row) => row.enabled).length} of ${rows.length} on`}
      action={
        id && (
          <Link className={styles.addLink} href="/automations" aria-label="Manage automations">
            <SlidersHorizontal size={16} strokeWidth={1.6} aria-hidden="true" />
          </Link>
        )
      }
    >
      {(rows) => (
        <>
          <div className={styles.cards}>
            {rows
              .toSorted((a, b) => Number(b.enabled) - Number(a.enabled))
              .slice(0, limit)
              .toSorted((a, b) => a.name.localeCompare(b.name))
              .map((row) => (
                <AutomationCard
                  key={row.id}
                  automation={row}
                  editable={editable && row.id !== id && Boolean(row.definition?.entry)}
                />
              ))}
          </div>
          <More href="/automations" shown={limit} total={rows.length} />
        </>
      )}
    </QuerySection>
  );
}

function AutomationCard({
  automation,
  editable,
}: {
  automation: AutomationRow;
  editable: boolean;
}) {
  const client = useQueryClient();
  const change = useMutation({
    meta: { successMessage: automation.enabled ? 'Automation paused' : 'Automation resumed' },
    mutationFn: async (enabled: boolean) => {
      const path = `automations/${automation.id}`;
      const { identifier, name, definition } = await api<AutomationRow>(path);
      return api(path, 'PUT', { identifier, name, definition, enabled });
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['api'] }),
  });
  const on = change.isPending ? change.variables : automation.enabled;
  const { trigger = '', ...definition } = automation.definition ?? {};
  const steps = firstSteps(definition, 2);
  const Trigger = trigger === 'contact.created' ? UserPlus : Zap;
  return (
    <div className={styles.card}>
      <div className={styles.line}>
        <Link className={styles.cardTitle} href={`/automations/${automation.id}`}>
          {automation.name}
        </Link>
        {editable && (
          <Switch
            size="sm"
            aria-label={`Run ${automation.name}`}
            checked={on}
            aria-busy={change.isPending}
            onCheckedChange={() => {
              if (!change.isPending) change.mutate(!automation.enabled);
            }}
          />
        )}
      </div>
      <div className={styles.line}>
        <span
          className={styles.steps}
          role="img"
          aria-label={[trigger, ...steps.map((step) => step.name ?? step.type)].join(', then ')}
        >
          <span className={styles.tile} data-tone="sage">
            <Trigger size={14} strokeWidth={1.6} />
          </span>
          {steps.map((step) => {
            const Icon = icons[step.type as keyof typeof icons] ?? Workflow;
            return (
              <Fragment key={step.id}>
                <ChevronRight size={12} strokeWidth={1.6} />
                <span className={styles.tile}>
                  <Icon size={14} strokeWidth={1.6} />
                </span>
              </Fragment>
            );
          })}
        </span>
        <span className={styles.figure}>
          {!on
            ? 'Paused'
            : automation.runs === undefined
              ? 'Running'
              : plural(automation.runs, 'run')}
        </span>
      </div>
      {change.error && (
        <span className={styles.problem} role="alert">
          {change.error.message}
        </span>
      )}
    </div>
  );
}

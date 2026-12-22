'use client';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { date, isMissing, useAction, useApi } from '../lib/api';
import { StatusPill } from './ds/badge';
import { Button, IconButton } from './ds/button';
import { RowActions, TableTitle } from './ds/data-table';
import { ConfirmDialog } from './ds/dialog';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { AlertList } from './monitoring/alert-list';
import { amount, ruleText, type Alert, type Rule } from './monitoring/alerts';
import styles from './monitoring/board.module.css';
import type { Listed } from './monitoring/data';
import { EngineMissing, ReportCard } from './monitoring/parts';
import { RuleDialog } from './monitoring/rule-dialog';
import { RuleDrawer } from './monitoring/rule-drawer';
import { TableCard } from './monitoring/table-card';
import { useAddressItem } from './operations/address';
import { plural } from './side-panel/sections/numbers';

const title = 'Alerts';
const description = 'Know about a problem with your email before your users tell you.';

function DeleteRule({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const remove = useAction(`platform/alerts/rules/${rule.id}`, 'DELETE');
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title="Delete this alert rule?"
      description={`Flare stops checking “${rule.name}” and closes its open alert.`}
      confirmLabel="Delete rule"
      onConfirm={() => remove.mutateAsync({}).then(() => undefined)}
    />
  );
}

export function AlertsPage({ writable }: { writable: boolean }) {
  const rules = useApi<Listed<Rule>>('platform/alerts/rules?limit=50', 30000);
  const open = useApi<Listed<Alert>>('platform/alerts?status=open&limit=50', 15000);
  const resolved = useApi<Listed<Alert>>('platform/alerts?status=resolved&limit=10', 60000);
  const asked = useSearchParams().get('create') === 'rule';
  const [editing, setEditing] = useState<Rule | 'new'>();
  const [removing, setRemoving] = useState<Rule>();
  const looking = useAddressItem('rule');
  const shown = editing ?? (asked && writable ? 'new' : undefined);
  const close = () => {
    setEditing(undefined);
    if (asked) window.history.replaceState(null, '', window.location.pathname);
  };
  if (isMissing(rules.error))
    return (
      <PageBody>
        <PageHeader title={title} description={description} />
        <EngineMissing />
      </PageBody>
    );
  const firing = new Set(open.data?.data.map(({ rule_id }) => rule_id));
  const count = open.data?.data.length ?? 0;
  return (
    <PageBody>
      <PageHeader
        title={title}
        description={description}
        status={
          count > 0 && (
            <StatusPill tone="amber">
              {open.data?.has_more ? `${count}+ alerts` : plural(count, 'alert')}
            </StatusPill>
          )
        }
        primary={
          writable
            ? {
                label: 'New alert rule',
                icon: <Plus size={16} />,
                onSelect: () => setEditing('new'),
              }
            : undefined
        }
      />
      <div className={styles.board}>
        <div className={styles.pair}>
          <ReportCard
            title="Open alerts"
            description="An alert closes by itself once its value has been back to normal for 10 minutes."
            query={open}
          >
            {({ data }) =>
              data.length ? (
                <AlertList label="Open alerts" alerts={data} rules={rules.data?.data} />
              ) : (
                <EmptyState size="compact" title="Nothing is wrong">
                  No alert is open right now.
                </EmptyState>
              )
            }
          </ReportCard>
          <ReportCard
            title="Recently resolved"
            description="The last 10 alerts that closed."
            query={resolved}
          >
            {({ data }) =>
              data.length ? (
                <AlertList label="Resolved alerts" alerts={data} rules={rules.data?.data} />
              ) : (
                <EmptyState size="compact" title="Nothing resolved yet">
                  An alert moves here when it closes.
                </EmptyState>
              )
            }
          </ReportCard>
        </div>
      </div>
      <TableCard<Rule>
        title="Alert rules"
        note={
          writable
            ? 'Checked about once a minute.'
            : 'Checked about once a minute. Your role can read rules but not change them.'
        }
        query={rules}
        rows={rules.data?.data ?? []}
        rowId={({ id }) => id}
        rowName={({ name }) => name}
        onRowOpen={({ id }) => looking.show(id)}
        noun="rules"
        lines={2}
        skeletonRows={4}
        empty={{
          title: 'No alert rules yet',
          text: writable
            ? 'A rule watches one number, such as the bounce rate, and tells you when it crosses a line.'
            : 'Someone who can change this environment can add them.',
          action: writable && (
            <Button size="sm" onClick={() => setEditing('new')}>
              Create the first rule
            </Button>
          ),
        }}
        columns={[
          {
            id: 'name',
            header: 'Rule',
            cell: (rule) => (
              <TableTitle
                title={<span title={rule.name}>{rule.name}</span>}
                detail={<span title={ruleText(rule)}>{ruleText(rule)}</span>}
              />
            ),
          },
          {
            id: 'state',
            header: 'Status',
            kind: 'pill',
            width: 112,
            cell: ({ id, enabled }) =>
              !enabled ? (
                <StatusPill>Off</StatusPill>
              ) : firing.has(id) ? (
                <StatusPill tone="red">Firing</StatusPill>
              ) : (
                <StatusPill tone="sage">On</StatusPill>
              ),
          },
          {
            id: 'value',
            header: 'Last value',
            width: 152,
            cell: ({ evaluated_at, last_value, unit }) =>
              evaluated_at ? (
                <TableTitle
                  title={last_value === null ? 'Not enough email' : amount(last_value, unit)}
                  detail={date(evaluated_at)}
                />
              ) : (
                'Not checked yet'
              ),
          },
          {
            id: 'emails',
            header: 'Emails',
            width: 216,
            cell: ({ emails }) => (
              <span title={emails.join(', ')}>{emails.join(', ') || 'Nobody'}</span>
            ),
          },
          ...(writable
            ? [
                {
                  id: 'actions',
                  header: 'Actions',
                  kind: 'actions' as const,
                  width: 92,
                  cell: (rule: Rule) => (
                    <RowActions>
                      <IconButton
                        size="sm"
                        label={`Edit ${rule.name}`}
                        onClick={() => setEditing(rule)}
                      >
                        <Pencil size={16} aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        size="sm"
                        label={`Delete ${rule.name}`}
                        onClick={() => setRemoving(rule)}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </IconButton>
                    </RowActions>
                  ),
                },
              ]
            : []),
        ]}
      />
      <RuleDrawer
        rule={rules.data?.data.find(({ id }) => id === looking.id)}
        open={looking.open}
        onClose={looking.close}
        onEdit={
          writable
            ? (rule) => {
                looking.close();
                setEditing(rule);
              }
            : undefined
        }
      />
      {shown && <RuleDialog rule={shown === 'new' ? undefined : shown} onClose={close} />}
      {removing && <DeleteRule rule={removing} onClose={() => setRemoving(undefined)} />}
    </PageBody>
  );
}

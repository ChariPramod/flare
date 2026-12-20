'use client';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { date, isMissing, useAction, useApi } from '../lib/api';
import {
  Badge,
  Button,
  ConfirmButton,
  DataTable,
  Empty,
  EngineMissing,
  ErrorBox,
  Field,
  Loading,
  Modal,
  PageHeader,
} from './ui';
import styles from './platform.module.css';

type Alert = {
  id: string;
  message: string;
  created_at: string;
  resolved_at: string | null;
};
type Unit = 'percent' | 'seconds' | 'count';
type Rule = {
  id: string;
  name: string;
  metric: string;
  threshold: number;
  window_minutes: number;
  minimum_sent: number;
  emails: string[];
  enabled: boolean;
  last_value: number | null;
  evaluated_at: string | null;
  unit: Unit;
};
type Metric = {
  label: string;
  hint: string;
  unit: Unit;
  threshold: number;
  window?: number;
  rate?: boolean;
};

const metrics: Record<string, Metric> = {
  bounce_rate: {
    label: 'Bounce rate',
    hint: 'Share of emails that receiving servers refused. Keep it under 2%.',
    unit: 'percent',
    threshold: 4,
    window: 60,
    rate: true,
  },
  complaint_rate: {
    label: 'Spam complaint rate',
    hint: 'Share of delivered emails marked as spam. Keep it under 0.1%.',
    unit: 'percent',
    threshold: 0.1,
    window: 1440,
    rate: true,
  },
  delivery_latency: {
    label: 'Delivery time',
    hint: 'Time in which 95% of emails were accepted by the receiving server.',
    unit: 'seconds',
    threshold: 300,
    window: 60,
  },
  queue_depth: {
    label: 'Emails waiting',
    hint: 'Emails that are due but not sent yet.',
    unit: 'count',
    threshold: 1000,
  },
  webhook_failures: {
    label: 'Failed webhook deliveries',
    hint: 'Attempts your endpoints did not accept.',
    unit: 'count',
    threshold: 10,
    window: 60,
  },
  quota_usage: {
    label: 'Daily limit used',
    hint: 'Share of your daily sending limit that is already used.',
    unit: 'percent',
    threshold: 80,
  },
};
const units = { percent: '%', seconds: ' seconds', count: '' };
const amount = (value: number, unit: Unit) =>
  `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}${units[unit]}`;
const minutes = (value: number) =>
  value % 60 ? `${value} minutes` : value === 60 ? 'hour' : `${value / 60} hours`;

function RuleForm({ rule, onClose }: { rule?: Rule; onClose: () => void }) {
  const [metric, setMetric] = useState(rule?.metric ?? 'bounce_rate');
  const save = useAction(
    rule ? `platform/alerts/rules/${rule.id}` : 'platform/alerts/rules',
    rule ? 'PATCH' : 'POST',
    false,
    { successMessage: rule ? 'Alert rule saved' : 'Alert rule created' },
  );
  const kind = metrics[metric]!;
  return (
    <Modal
      open
      onOpenChange={onClose}
      pending={save.isPending}
      title={rule ? 'Edit alert rule' : 'New alert rule'}
      description="Flare checks every rule about once a minute and tells you when its limit is reached."
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          const name = String(values.get('name')).trim();
          save.mutate(
            {
              ...(!rule && { metric }),
              ...(name && { name }),
              threshold: Number(values.get('threshold')),
              ...(kind.window && { window_minutes: Number(values.get('window_minutes')) }),
              ...(kind.rate && { minimum_sent: Number(values.get('minimum_sent')) }),
              emails: String(values.get('emails'))
                .split(/[\s,]+/)
                .filter(Boolean),
              enabled: values.has('enabled'),
            },
            { onSuccess: onClose },
          );
        }}
      >
        <Field label="Measure" hint={kind.hint}>
          <select
            value={metric}
            disabled={Boolean(rule)}
            onChange={(event) => setMetric(event.target.value)}
          >
            {Object.entries(metrics).map(([value, { label }]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Name">
          <input
            name="name"
            maxLength={120}
            placeholder={kind.label}
            defaultValue={rule?.name}
            required={Boolean(rule)}
          />
        </Field>
        <div className="form-grid" key={metric}>
          <Field
            label={kind.unit === 'count' ? 'Alert at' : `Alert at (${units[kind.unit].trim()})`}
          >
            <input
              name="threshold"
              type="number"
              min="0"
              step="any"
              required
              defaultValue={rule?.threshold ?? kind.threshold}
            />
          </Field>
          {kind.window && (
            <Field label="Measured over (minutes)">
              <input
                name="window_minutes"
                type="number"
                min="5"
                max="1440"
                required
                defaultValue={rule?.window_minutes ?? kind.window}
              />
            </Field>
          )}
          {kind.rate && (
            <Field label="Only after this many emails" hint="Avoids alerts from a few emails.">
              <input
                name="minimum_sent"
                type="number"
                min="0"
                required
                defaultValue={rule?.minimum_sent ?? 100}
              />
            </Field>
          )}
        </div>
        <Field
          label="Email these people"
          hint="Up to 10 addresses, separated by commas. Alerts always appear on this page."
        >
          <input
            name="emails"
            placeholder="ops@yourcompany.com"
            defaultValue={rule?.emails.join(', ')}
          />
        </Field>
        <label className={`${styles.check} ${styles.spaced}`}>
          <input name="enabled" type="checkbox" defaultChecked={rule?.enabled ?? true} />
          Rule is on
        </label>
        <ErrorBox error={save.error} />
        <div className="dialog-actions">
          <Button type="button" disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button className="primary" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : rule ? 'Save rule' : 'Create rule'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function RuleActions({ rule, onEdit }: { rule: Rule; onEdit: () => void }) {
  const remove = useAction(`platform/alerts/rules/${rule.id}`, 'DELETE');
  return (
    <div className="actions">
      <Button className="compact" aria-label={`Edit ${rule.name}`} onClick={onEdit}>
        Edit
      </Button>
      <ConfirmButton
        className="compact danger"
        aria-label={`Delete ${rule.name}`}
        title="Delete this alert rule?"
        description={`Flare stops checking “${rule.name}” and closes its open alert.`}
        onConfirm={() => remove.mutateAsync({})}
      >
        Delete
      </ConfirmButton>
    </div>
  );
}

export function AlertsPage({ writable }: { writable: boolean }) {
  const rules = useApi<{ data: Rule[] }>('platform/alerts/rules?limit=50', 30000);
  const open = useApi<{ data: Alert[] }>('platform/alerts?status=open&limit=50', 15000);
  const resolved = useApi<{ data: Alert[] }>('platform/alerts?status=resolved&limit=10', 60000);
  const [editing, setEditing] = useState<Rule | 'new'>();
  const missing = isMissing(rules.error);
  return (
    <>
      <PageHeader
        title="Alerts"
        description="Know about a problem with your email before your users tell you."
        actions={
          !missing && (
            <Button className="primary" disabled={!writable} onClick={() => setEditing('new')}>
              <Plus size={15} aria-hidden="true" />
              New alert rule
            </Button>
          )
        }
      />
      {missing ? (
        <EngineMissing />
      ) : (
        <>
          <section className="panel" aria-label="Open alerts">
            <div className={`panel-heading ${styles.heading}`}>
              <div>
                <h2>Open alerts</h2>
                <p>
                  An alert closes by itself once its value has been back to normal for 10 minutes.
                </p>
              </div>
            </div>
            <ErrorBox error={open.error} />
            {open.isPending ? (
              <Loading />
            ) : open.data?.data.length ? (
              <ul className={styles.list}>
                {open.data.data.map((alert) => (
                  <li key={alert.id}>
                    <div className={styles.row}>
                      <span>{alert.message}</span>
                      <Badge tone="failed">Open</Badge>
                    </div>
                    <p className={styles.note}>Since {date(alert.created_at)}</p>
                  </li>
                ))}
              </ul>
            ) : (
              open.data && <Empty title="Nothing is wrong">No alert is open right now.</Empty>
            )}
          </section>
          <h2 className="section-title">Alert rules</h2>
          <DataTable
            label="Alert rules"
            searchMode="none"
            paginate={false}
            loading={rules.isPending}
            refreshing={rules.isFetching && !rules.isPending}
            error={rules.error}
            onRetry={() => void rules.refetch()}
            data={rules.data?.data ?? []}
            columns={[
              {
                accessorKey: 'name',
                header: 'Rule',
                cell: ({ row: { original: rule } }) => (
                  <>
                    <strong className="strong">{rule.name}</strong>
                    <small className="muted block">
                      {metrics[rule.metric]?.label ?? rule.metric} reaches{' '}
                      {amount(rule.threshold, rule.unit)}
                      {metrics[rule.metric]?.window &&
                        ` over the last ${minutes(rule.window_minutes)}`}
                    </small>
                  </>
                ),
              },
              {
                accessorKey: 'last_value',
                header: 'Last value',
                cell: ({ row: { original: rule } }) =>
                  rule.evaluated_at ? (
                    <>
                      {rule.last_value === null
                        ? 'Not enough email'
                        : amount(rule.last_value, rule.unit)}
                      <small className="muted block">{date(rule.evaluated_at)}</small>
                    </>
                  ) : (
                    'Not checked yet'
                  ),
              },
              {
                accessorKey: 'emails',
                header: 'Emails',
                enableSorting: false,
                cell: ({ row: { original: rule } }) => rule.emails.join(', ') || 'Nobody',
              },
              {
                accessorKey: 'enabled',
                header: 'Status',
                cell: ({ row: { original: rule } }) => (
                  <Badge tone={rule.enabled ? 'active' : 'neutral'}>
                    {rule.enabled ? 'On' : 'Off'}
                  </Badge>
                ),
              },
              {
                id: 'actions',
                header: '',
                enableSorting: false,
                cell: ({ row: { original: rule } }) =>
                  writable && <RuleActions rule={rule} onEdit={() => setEditing(rule)} />,
              },
            ]}
          />
          {resolved.data && resolved.data.data.length > 0 && (
            <section className={`panel ${styles.wide}`} aria-label="Recently resolved">
              <div className={`panel-heading ${styles.heading}`}>
                <h2>Recently resolved</h2>
              </div>
              <ul className={styles.list}>
                {resolved.data.data.map((alert) => (
                  <li key={alert.id}>
                    {alert.message}
                    <p className={styles.note}>
                      {date(alert.created_at)} to {date(alert.resolved_at)}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {editing && (
        <RuleForm
          rule={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(undefined)}
        />
      )}
    </>
  );
}

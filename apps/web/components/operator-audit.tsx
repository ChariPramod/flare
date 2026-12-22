'use client';
import { date, pretty, useApi } from '../lib/api';
import { ErrorBox, Loading } from './ui';
import type { Policy } from './operator-policy';
import { stateLabels } from './operator-types';
import styles from './operator.module.css';

type Entry = {
  id: string;
  actor_id: string;
  actor_email: string | null;
  action: string;
  created_at: string;
  metadata: Record<string, unknown> & {
    reason?: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
  };
};
const actions: Record<string, string> = {
  'operator.organization.created': 'Created the organization',
  'operator.owner.invited': 'Invited an owner',
  'operator.sending_policy.updated': 'Changed the sending policy',
  'operator.sending_policy.auto_suspended': 'Suspended automatically',
  'operator.credential.updated': 'Changed an API key’s sending permissions',
  'operator.suppression.restored': 'Restored a suppressed address',
};
const fields: Record<string, string> = {
  state: 'Sending',
  daily_limit: 'Daily limit',
  per_minute_limit: 'Per-minute limit',
  complaint_threshold: 'Complaint threshold',
  hard_bounce_rate: 'Bounce rate threshold',
  hard_bounce_min: 'Bounce sample',
  marketing_enabled: 'Marketing allowed',
  default_traffic_class: 'Default mail type',
  trust_tier: 'Trust tier',
  route_bindings: 'Routes',
};
function shown(value: unknown): string {
  if (typeof value === 'string' && value in stateLabels)
    return stateLabels[value as keyof typeof stateLabels];
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (value && typeof value === 'object') return Object.keys(value).join(' + ') || 'none';
  return value === null || value === undefined ? 'none' : String(value);
}
type Values = object | null | undefined;
function changes(from: Values, to: Values) {
  if (!from || !to) return [];
  const before = from as Record<string, unknown>,
    after = to as Record<string, unknown>;
  return Object.entries(fields).flatMap(([key, label]) => {
    if (!(key in before) || !(key in after)) return [];
    if (key === 'hard_bounce_rate' && Number(before[key]) === Number(after[key])) return [];
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) return [];
    const old = shown(before[key]);
    const now = shown(after[key]);
    return [old === now ? `${label} changed` : `${label}: ${old} → ${now}`];
  });
}

export function PolicyMoved({ before, after }: { before: Policy; after: Policy }) {
  if (before.revision === after.revision) return null;
  const list = changes(before, after);
  return (
    <div className={styles.notice} role="status">
      <strong>This policy changed after you opened it.</strong>{' '}
      {list.length
        ? list.join(' · ')
        : 'An API key permission, a blocked address or domain evidence was changed.'}
    </div>
  );
}

export function OperatorAudit({ org }: { org: string }) {
  const audit = useApi<Entry[]>(`operator/sending-policies/${org}/audit`);
  if (audit.isPending) return <Loading />;
  return (
    <section className="panel" aria-label="Staff actions">
      <h2>Staff actions</h2>
      <p>The latest 100 changes that staff or the platform made to this organization.</p>
      <ErrorBox error={audit.error} />
      {audit.data?.length ? (
        <ol className={styles.audit}>
          {audit.data.map((entry) => (
            <li key={entry.id}>
              <div>
                <strong>{actions[entry.action] ?? entry.action}</strong>
                <span className="muted small">
                  {entry.actor_email ?? entry.actor_id} · {date(entry.created_at)}
                </span>
              </div>
              {entry.metadata.reason && <p>{entry.metadata.reason}</p>}
              {typeof entry.metadata.owner_email === 'string' && (
                <p>{entry.metadata.owner_email}</p>
              )}
              {changes(entry.metadata.before, entry.metadata.after).map((change) => (
                <p key={change} className="muted small">
                  {change}
                </p>
              ))}
              <details>
                <summary>Full record</summary>
                <pre className="code-block">{pretty(entry.metadata)}</pre>
              </details>
            </li>
          ))}
        </ol>
      ) : (
        !audit.error && <p className="muted">No staff actions yet.</p>
      )}
    </section>
  );
}

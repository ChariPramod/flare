'use client';
import { useApi } from '../lib/api';
import { Banner } from './ds/banner';
import { SectionCard } from './ds/page-layout';
import { FullRecord, Waiting } from './operator-parts';
import type { Policy } from './operator-policy';
import { stateLabels } from './operator-types';
import { ProblemBanner, Quiet, words } from './sending-parts';
import { byDay } from './side-panel/sections/activity';
import { clock } from './side-panel/sections/numbers';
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
const after = ({ action, metadata }: Entry) =>
  action === 'operator.credential.updated'
    ? {
        mail_traffic_class: metadata.traffic_class,
        critical_sending: metadata.critical_sending,
      }
    : metadata.after;
const about = ({ metadata }: Entry) =>
  [metadata.owner_email, metadata.email].find((value) => typeof value === 'string');
const actions: Record<string, string> = {
  'operator.organization.created': 'Created the organization',
  'operator.owner.invited': 'Invited an owner',
  'operator.sending_policy.updated': 'Changed the sending policy',
  'operator.sending_policy.auto_suspended': 'Suspended automatically',
  'operator.credential.updated': 'Changed an API key’s sending permissions',
  'operator.suppression.restored': 'Restored a suppressed address',
};
const actionName = (action: string) =>
  actions[action] ?? words(action.replace(/^operator\./, '').replaceAll('.', ' '));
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
  mail_traffic_class: 'Kind of mail',
  critical_sending: 'Critical sending',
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
    <Banner tone="amber" title="This policy changed after you opened it.">
      {list.length
        ? list.join(' · ')
        : 'An API key permission, a blocked address or domain evidence was changed.'}
    </Banner>
  );
}

export function OperatorAudit({ org }: { org: string }) {
  const audit = useApi<Entry[]>(`operator/sending-policies/${org}/audit`);
  return (
    <SectionCard
      role="region"
      aria-label="Staff actions"
      title="Staff actions"
      description="The latest 100 changes that staff or the platform made to this organization."
    >
      <ProblemBanner
        title="Staff actions could not be loaded"
        error={audit.error}
        busy={audit.isFetching}
        onRetry={() => void audit.refetch()}
      />
      {audit.isPending ? (
        <Waiting label="Loading staff actions" />
      ) : audit.data?.length ? (
        byDay(audit.data, new Date()).map(({ label, items }) => (
          <section key={label} aria-label={label}>
            <h4 className={styles.day}>{label}</h4>
            <ol className={styles.entries}>
              {items.map((entry) => (
                <li key={entry.id}>
                  <div className={styles.entry}>
                    <strong>{actionName(entry.action)}</strong>
                    <span>
                      {entry.actor_email ?? entry.actor_id} ·{' '}
                      <time dateTime={entry.created_at} className={styles.number}>
                        {clock(new Date(entry.created_at))}
                      </time>
                    </span>
                  </div>
                  {changes(entry.metadata.before, after(entry)).map((change) => (
                    <p key={change} className={styles.text}>
                      {change}
                    </p>
                  ))}
                  {about(entry) && <p className={styles.text}>{about(entry)}</p>}
                  {entry.metadata.reason && (
                    <p className={`${styles.text} ${styles.muted}`}>{entry.metadata.reason}</p>
                  )}
                  <FullRecord value={entry.metadata} />
                </li>
              ))}
            </ol>
          </section>
        ))
      ) : (
        !audit.error && <Quiet>No staff actions yet.</Quiet>
      )}
    </SectionCard>
  );
}

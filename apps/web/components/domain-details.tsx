'use client';
import Link from 'next/link';
import { CircleCheck, CircleHelp, CircleX, KeyRound, RefreshCw, TriangleAlert } from 'lucide-react';
import { date, useAction, useApi } from '../lib/api';
import { Badge, Button, ConfirmButton, CopyButton, Empty, ErrorBox, Loading, WithCode } from './ui';
import styles from './platform.module.css';

type DnsRecord = {
  record: string;
  name: string;
  host: string;
  type: string;
  status: string;
  value: string;
  priority?: number;
  found?: string[];
  problem?: string | null;
};
export type DomainDetails = {
  id: string;
  name: string;
  status: string;
  checked_at: string | null;
  records: DnsRecord[];
  dmarc?: DnsRecord | null;
  dkim_rotation?: { selector: string; current_selector: string };
};
type Outcome = 'pass' | 'warn' | 'fail' | 'unknown';
type Health = {
  score: number;
  checks: Record<'spf' | 'dkim' | 'dmarc' | 'mx' | 'return_path', Outcome>;
  findings: {
    id: string;
    severity: 'high' | 'medium' | 'low';
    title: string;
    detail: string;
    fix: string;
  }[];
  reputation: {
    status: 'healthy' | 'warning' | 'critical' | 'not_enough_data';
    sent: number;
    delivered: number;
    bounced: number;
    complained: number;
    bounce_rate: number;
    complaint_rate: number;
  };
};

const recordStatus: Record<string, [string, string]> = {
  not_started: ['Not checked', 'neutral'],
  pending: ['Pending', 'pending'],
  verified: ['Verified', 'verified'],
  failed: ['Failed', 'failed'],
  temporary_failure: ['Could not check', 'pending'],
};
const outcomes = {
  pass: ['passes', CircleCheck, styles.good],
  warn: ['needs attention', TriangleAlert, undefined],
  fail: ['fails', CircleX, styles.bad],
  unknown: ['could not be checked', CircleHelp, undefined],
} as const;
const checkNames = {
  spf: 'SPF',
  dkim: 'DKIM',
  dmarc: 'DMARC',
  mx: 'Incoming mail',
  return_path: 'Return path',
};
const severities = {
  high: ['Fix now', 'failed'],
  medium: ['Fix soon', 'pending'],
  low: ['Improve', 'neutral'],
} as const;
const reputations = {
  healthy: ['Healthy', 'verified'],
  warning: ['Watch', 'pending'],
  critical: ['Act', 'failed'],
  not_enough_data: ['Not enough email yet', 'neutral'],
} as const;
const percent = (rate: number) =>
  `${(rate * 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;

export function DomainStatus({ status }: { status: string }) {
  const tone = { partially_verified: 'pending', partially_failed: 'failed' }[status] ?? status;
  return <Badge tone={tone}>{status.replaceAll('_', ' ')}</Badge>;
}

export function DomainRecords({ domain, writable }: { domain: DomainDetails; writable: boolean }) {
  const rotate = useAction(`platform/domains/${domain.id}/dkim/rotate`, 'POST', false, {
    successMessage: 'New DKIM key created',
  });
  const rotation = domain.dkim_rotation;
  return (
    <section className="panel" aria-label="DNS records">
      <div className={`panel-heading ${styles.heading}`}>
        <div>
          <h2>DNS records</h2>
          <p>
            Keep these records in place.{' '}
            {domain.checked_at ? `Last checked ${date(domain.checked_at)}.` : 'Not checked yet.'}{' '}
            DNS changes can take a few hours to appear.
          </p>
        </div>
        <ConfirmButton
          className="compact"
          disabled={!writable || rotate.isPending || Boolean(rotation)}
          title="Create a new DKIM key?"
          description="Flare adds a new DKIM record for you to publish. The current key keeps signing your email until the new record is visible, then Flare switches by itself."
          onConfirm={() => rotate.mutateAsync({})}
        >
          <KeyRound size={14} aria-hidden="true" />
          Rotate DKIM key
        </ConfirmButton>
      </div>
      {rotation && (
        <div className={`info-banner ${styles.rotation}`}>
          <div>
            <strong>A new DKIM key is waiting for its DNS record</strong>
            <p>
              Publish the record marked “New key” below. Keep the record of{' '}
              <code>{rotation.current_selector}</code> until Flare has switched to{' '}
              <code>{rotation.selector}</code>.
            </p>
          </div>
        </div>
      )}
      <div className={`table-scroll ${styles.table}`}>
        <table>
          <thead>
            <tr>
              <th scope="col">Type</th>
              <th scope="col">Name</th>
              <th scope="col">Value</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {[...domain.records, ...(domain.dmarc ? [domain.dmarc] : [])].map((record) => {
              const [label, tone] = recordStatus[record.status] ?? [record.status, 'neutral'];
              return (
                <tr key={`${record.type}/${record.host}`}>
                  <td className={styles.type}>
                    <Badge tone="neutral">{record.type}</Badge>
                    <small className="muted block">{record.record}</small>
                    {record.record === 'DMARC' && (
                      <small className="muted block">Recommended</small>
                    )}
                    {rotation && record.host.startsWith(`${rotation.selector}.`) && (
                      <small className="strong block">New key</small>
                    )}
                  </td>
                  <td className={styles.host}>
                    <div className={styles.copyable}>
                      <div>
                        <code>{record.name}</code>
                        <small>{record.host}</small>
                      </div>
                      <CopyButton
                        value={record.name}
                        label={`Copy name of ${record.record} ${record.type} record`}
                      />
                    </div>
                  </td>
                  <td className={styles.host}>
                    <div className={styles.copyable}>
                      <div>
                        <code className={styles.value}>{record.value}</code>
                        {record.priority !== undefined && <small>Priority {record.priority}</small>}
                      </div>
                      <CopyButton
                        value={record.value}
                        label={`Copy value of ${record.record} ${record.type} record`}
                      />
                    </div>
                  </td>
                  <td className={styles.status}>
                    <Badge tone={tone}>{label}</Badge>
                    {record.problem && (
                      <p className={styles.note}>
                        <WithCode text={record.problem} />
                      </p>
                    )}
                    {record.found && record.found.length > 0 && (
                      <p className={styles.note}>
                        Found:{' '}
                        {record.found.map((value) => (
                          <code className={styles.value} key={value}>
                            {value}
                          </code>
                        ))}
                      </p>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function DomainHealth({ id }: { id: string }) {
  const query = useApi<Health>(`platform/domains/${id}/health`);
  const health = query.data;
  return (
    <section className="panel" aria-label="Domain health">
      <div className={`panel-heading ${styles.heading}`}>
        <div>
          <h2>Health</h2>
          <p>What mailbox providers find when they check this domain.</p>
        </div>
        <Button
          className="compact"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw size={14} aria-hidden="true" />
          {query.isFetching ? 'Checking…' : 'Check again'}
        </Button>
      </div>
      <ErrorBox error={query.error} />
      {query.isPending && <Loading />}
      {health && (
        <div className={styles.pair}>
          <div>
            <p>
              <strong className={styles.score}>{health.score}</strong> out of 100
            </p>
            <ul className={styles.checks} aria-label="Checks">
              {Object.entries(checkNames).map(([key, name]) => {
                const [meaning, Icon, className] =
                  outcomes[health.checks[key as keyof typeof checkNames]];
                return (
                  <li key={key}>
                    <Icon size={16} className={className} aria-hidden="true" />
                    {name} {meaning}
                  </li>
                );
              })}
            </ul>
            <div className={styles.row}>
              <h3>Last 30 days</h3>
              <Badge tone={reputations[health.reputation.status][1]}>
                {reputations[health.reputation.status][0]}
              </Badge>
            </div>
            <dl className={styles.facts}>
              {[
                ['Sent', health.reputation.sent.toLocaleString()],
                ['Delivered', health.reputation.delivered.toLocaleString()],
                [
                  'Bounced',
                  `${health.reputation.bounced.toLocaleString()} (${percent(health.reputation.bounce_rate)})`,
                ],
                [
                  'Marked as spam',
                  `${health.reputation.complained.toLocaleString()} (${percent(health.reputation.complaint_rate)})`,
                ],
              ].map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <Link className={`small ${styles.link}`} href={`/monitoring?domain_id=${id}`}>
              See this domain in Monitoring
            </Link>
          </div>
          {health.findings.length ? (
            <ul className={styles.list} aria-label="Findings">
              {health.findings.map((finding) => (
                <li key={finding.id}>
                  <div className={styles.row}>
                    <strong className="strong">{finding.title}</strong>
                    <Badge tone={severities[finding.severity][1]}>
                      {severities[finding.severity][0]}
                    </Badge>
                  </div>
                  <p className={styles.note}>
                    <WithCode text={finding.detail} />
                  </p>
                  <p className={styles.fix}>
                    <strong className="strong">What to do:</strong> <WithCode text={finding.fix} />
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="Nothing to fix">Every check on this domain passed.</Empty>
          )}
        </div>
      )}
    </section>
  );
}

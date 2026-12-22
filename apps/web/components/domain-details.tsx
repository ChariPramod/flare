'use client';
import {
  CircleCheck,
  CircleHelp,
  CircleX,
  ClipboardList,
  FileDown,
  KeyRound,
  RotateCw,
  Share2,
  TriangleAlert,
} from 'lucide-react';
import { useState } from 'react';
import { date, useAction, useApi } from '../lib/api';
import {
  changeText,
  dnsInstructions,
  isAbsent,
  type DnsProvider,
  type DnsRecord,
} from '../lib/dns-records';
import { downloadFrom } from '../lib/download';
import { Badge, StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Card } from './ds/card';
import { CopyButton } from './ds/copy-button';
import { DataTable, type TableColumn } from './ds/data-table';
import { ConfirmDialog } from './ds/dialog';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ds/menu';
import { formatNumber } from './ds/motion';
import { PageSection } from './ds/page-layout';
import { ProgressRing } from './ds/progress-ring';
import { SkeletonCard } from './ds/skeleton';
import { TextLink } from './ds/text-link';
import { toast } from './ds/toast';
import { message, ProblemBanner, WithCode, words } from './sending-parts';
import styles from './sending.module.css';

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
export type RecordRow = {
  id: string;
  type: string;
  purpose: string;
  name: string;
  value: string;
  status: { label: string; tone: Tone };
  marks?: string[];
  priority?: number;
  problem?: string | null;
  found?: string[];
  expected?: string | null;
  todo?: string;
  copyName: string;
  copyValue: string;
};

export const recordStatus: Record<string, { label: string; tone: Tone }> = {
  not_started: { label: 'Not checked', tone: 'neutral' },
  pending: { label: 'Pending', tone: 'amber' },
  verified: { label: 'Verified', tone: 'sage' },
  failed: { label: 'Failed', tone: 'red' },
  temporary_failure: { label: 'Could not check', tone: 'amber' },
};
export const statusOf = (status: string) =>
  recordStatus[status] ?? { label: words(status), tone: 'neutral' as const };

const outcomes = {
  pass: ['passes', CircleCheck, 'sage'],
  warn: ['needs attention', TriangleAlert, 'amber'],
  fail: ['fails', CircleX, 'red'],
  unknown: ['could not be checked', CircleHelp, 'neutral'],
} as const;
const checkNames = {
  spf: 'SPF',
  dkim: 'DKIM',
  dmarc: 'DMARC',
  mx: 'Incoming mail',
  return_path: 'Return path',
};
const severities = {
  high: ['Fix now', 'red'],
  medium: ['Fix soon', 'amber'],
  low: ['Improve', 'neutral'],
} as const;
const reputations = {
  healthy: ['Healthy', 'sage'],
  warning: ['Watch', 'amber'],
  critical: ['Act', 'red'],
  not_enough_data: ['Not enough email yet', 'neutral'],
} as const;
const domainTones: Record<string, Tone> = {
  verified: 'sage',
  pending: 'amber',
  partially_verified: 'amber',
  temporary_failure: 'amber',
  partially_failed: 'red',
  failed: 'red',
};
const percent = (rate: number) =>
  `${(rate * 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;

export function DomainStatus({ status }: { status: string }) {
  return <StatusPill tone={domainTones[status] ?? 'neutral'}>{words(status)}</StatusPill>;
}

function Copyable({ value, label, note }: { value: string; label: string; note?: string }) {
  return (
    <span className={styles.copyable}>
      <span>
        <code title={value}>{value}</code>
        {note && <small>{note}</small>}
      </span>
      <CopyButton value={value} label={label} size="xs" />
    </span>
  );
}

const recordColumns: TableColumn<RecordRow>[] = [
  {
    id: 'type',
    header: 'Record',
    cell: (record) => (
      <span className={styles.record}>
        <Badge>{record.type}</Badge>
        <span>
          {record.purpose}
          {record.marks?.map((mark) => (
            <small key={mark}>{mark}</small>
          ))}
        </span>
      </span>
    ),
  },
  {
    id: 'name',
    header: 'Name',
    width: 270,
    cell: (record) => <Copyable value={record.name} label={record.copyName} />,
  },
  {
    id: 'value',
    header: 'Value',
    width: 330,
    cell: (record) => (
      <Copyable
        value={record.value}
        label={record.copyValue}
        note={record.priority === undefined ? undefined : `Priority ${record.priority}`}
      />
    ),
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 150,
    cell: (record) => <StatusPill tone={record.status.tone}>{record.status.label}</StatusPill>,
  },
];

export function RecordTable({ records }: { records: RecordRow[] }) {
  const problems = records.filter(
    (record) => (record.problem || record.found?.length) && !isAbsent(record),
  );
  return (
    <>
      <DataTable
        label="DNS records to publish"
        columns={recordColumns}
        rows={records}
        rowId={({ id }) => id}
        noun="records"
        lines={2}
      />
      {problems.length > 0 && (
        <ul aria-label="Records to fix" className={styles.problems}>
          {problems.map((record) => (
            <li key={record.id}>
              <div className={styles.between}>
                <h3>
                  {record.purpose} {record.type} {record.todo && <Badge>{record.todo}</Badge>}
                </h3>
              </div>
              {record.problem && (
                <p>
                  <WithCode text={record.problem} />
                </p>
              )}
              {Boolean(record.found?.length) && (
                <p>
                  Found:{' '}
                  {record.found!.map((value) => (
                    <code className={styles.code} key={value}>
                      {value}
                    </code>
                  ))}
                </p>
              )}
              {record.expected && (
                <p className={styles.expected}>
                  <span>
                    Should be: <code className={styles.code}>{record.expected}</code>
                  </span>
                  <CopyButton
                    size="xs"
                    value={record.expected}
                    label={`Copy what ${record.purpose} ${record.type} should be`}
                  />
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

type DomainDns = { zone: string; provider: DnsProvider };

function ShareRecords({ domain, dns }: { domain: DomainDetails; dns?: DomainDns }) {
  const copy = () =>
    toast
      .promise(
        navigator.clipboard.writeText(dnsInstructions(domain.name, allRecords(domain), dns)),
        {
          loading: 'Copying…',
          success: 'Instructions copied',
          error: 'The instructions could not be copied',
        },
      )
      .catch(() => undefined);
  const save = () =>
    toast
      .promise(downloadFrom(`platform/domains/${domain.id}/zone-file`, `${domain.name}.zone`), {
        loading: 'Preparing the file…',
        success: 'Zone file saved',
        error: (error) => ({ title: 'The zone file was not saved', description: message(error) }),
      })
      .catch(() => undefined);
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" variant="outline" leading={<Share2 size={16} aria-hidden="true" />}>
          Share records
        </Button>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuItem
          icon={<ClipboardList size={16} />}
          detail="A message for whoever manages your DNS"
          onSelect={() => void copy()}
        >
          Copy instructions
        </MenuItem>
        <MenuItem
          icon={<FileDown size={16} />}
          detail="Import every record at once"
          onSelect={() => void save()}
        >
          Download zone file
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

function ProviderNote({ dns }: { dns: DomainDns }) {
  const { provider, zone } = dns;
  if (!provider.name) return null;
  return (
    <Banner
      tone="blue"
      title={`Your DNS is at ${provider.name}`}
      action={
        provider.url && (
          <TextLink href={provider.url} external>
            Open {provider.name}
          </TextLink>
        )
      }
    >
      Enter each name as it is shown here. {provider.name} adds .{zone} by itself.
    </Banner>
  );
}

const allRecords = (domain: DomainDetails) => [
  ...domain.records,
  ...(domain.dmarc ? [domain.dmarc] : []),
];

export function DomainRecords({ domain, writable }: { domain: DomainDetails; writable: boolean }) {
  const [rotating, setRotating] = useState(false);
  const rotate = useAction(`platform/domains/${domain.id}/dkim/rotate`, 'POST', false, {
    successMessage: 'New DKIM key created',
  });
  const rotation = domain.dkim_rotation;
  const dns = useApi<DomainDns>(`platform/domains/${domain.id}/dns`).data;
  const records = allRecords(domain).map((record): RecordRow => ({
    id: `${record.type}/${record.host}`,
    type: record.type,
    purpose: record.record,
    name: record.name,
    value: record.value,
    status:
      record.status !== 'verified' && isAbsent(record)
        ? { label: 'Not found', tone: 'amber' }
        : statusOf(record.status),
    priority: record.priority,
    problem: record.problem,
    found: record.found,
    expected: record.expected,
    todo: changeText(record),
    marks: [
      ...(record.record === 'DMARC' ? ['Recommended'] : []),
      ...(rotation && record.host.startsWith(`${rotation.selector}.`) ? ['New key'] : []),
    ],
    copyName: `Copy name of ${record.record} ${record.type} record`,
    copyValue: `Copy value of ${record.record} ${record.type} record`,
  }));
  return (
    <PageSection
      title="DNS records"
      description={`Keep these records in place. ${
        domain.checked_at ? `Last checked ${date(domain.checked_at)}.` : 'Not checked yet.'
      } DNS changes can take a few hours to appear.`}
      className={styles.records}
      action={
        <div className={styles.actions}>
          <ShareRecords domain={domain} dns={dns} />
          {writable && (
            <Button
              size="sm"
              variant="outline"
              disabled={Boolean(rotation)}
              loading={rotate.isPending}
              leading={<KeyRound size={16} aria-hidden="true" />}
              onClick={() => setRotating(true)}
            >
              Rotate DKIM key
            </Button>
          )}
        </div>
      }
    >
      {dns && domain.status !== 'verified' && <ProviderNote dns={dns} />}
      {rotation && (
        <Banner tone="amber" title="A new DKIM key is waiting for its DNS record">
          Publish the record marked “New key” below. Keep the record of{' '}
          <code className={styles.code}>{rotation.current_selector}</code> until Flare has switched
          to <code className={styles.code}>{rotation.selector}</code>.
        </Banner>
      )}
      <RecordTable records={records} />
      <ConfirmDialog
        open={rotating}
        onOpenChange={setRotating}
        icon={<KeyRound size={18} aria-hidden="true" />}
        title="Create a new DKIM key?"
        description="Flare adds a new DKIM record for you to publish. The current key keeps signing your email until the new record is visible, then Flare switches by itself."
        confirmLabel="Create new key"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await rotate.mutateAsync({});
        }}
      />
    </PageSection>
  );
}

export function DomainHealth({ id }: { id: string }) {
  const query = useApi<Health>(`platform/domains/${id}/health`);
  const health = query.data;
  return (
    <PageSection
      title="Health"
      aria-label="Domain health"
      aria-labelledby={undefined}
      description="What mailbox providers find when they check this domain."
      action={
        <Button
          size="sm"
          variant="outline"
          loading={query.isFetching}
          leading={<RotateCw size={16} aria-hidden="true" />}
          onClick={() => void query.refetch()}
        >
          Check again
        </Button>
      }
    >
      <ProblemBanner title="The health check failed" error={query.error} />
      {query.isPending && <SkeletonCard lines={4} />}
      {health && (
        <Card className={styles.health}>
          <div className={styles.healthFacts}>
            <div className={styles.score}>
              <ProgressRing
                size="lg"
                label="Health score"
                value={health.score}
                tone={health.score >= 80 ? 'sage' : health.score >= 50 ? 'amber' : 'red'}
              />
              <p>
                <strong>{health.score}</strong> out of 100
              </p>
            </div>
            <ul aria-label="Checks" className={styles.checks}>
              {Object.entries(checkNames).map(([key, name]) => {
                const [meaning, Icon, tone] =
                  outcomes[health.checks[key as keyof typeof checkNames]];
                return (
                  <li key={key} data-tone={tone}>
                    <Icon size={16} aria-hidden="true" />
                    <span>
                      {name} {meaning}
                    </span>
                  </li>
                );
              })}
            </ul>
            <div className={styles.reputation}>
              <div className={styles.between}>
                <h3>Last 30 days</h3>
                <Badge tone={reputations[health.reputation.status][1]}>
                  {reputations[health.reputation.status][0]}
                </Badge>
              </div>
              <KeyValueList>
                <KeyValue label="Sent" mono>
                  {formatNumber(health.reputation.sent)}
                </KeyValue>
                <KeyValue label="Delivered" mono>
                  {formatNumber(health.reputation.delivered)}
                </KeyValue>
                <KeyValue label="Bounced" mono>
                  {formatNumber(health.reputation.bounced)} (
                  {percent(health.reputation.bounce_rate)})
                </KeyValue>
                <KeyValue label="Marked as spam" mono>
                  {formatNumber(health.reputation.complained)} (
                  {percent(health.reputation.complaint_rate)})
                </KeyValue>
              </KeyValueList>
              <TextLink arrow href={`/monitoring?domain_id=${id}`}>
                See this domain in Monitoring
              </TextLink>
            </div>
          </div>
          {health.findings.length ? (
            <ul aria-label="Findings" className={styles.findings}>
              {health.findings.map((finding) => (
                <li key={finding.id}>
                  <div className={styles.between}>
                    <h3>{finding.title}</h3>
                    <Badge tone={severities[finding.severity][1]}>
                      {severities[finding.severity][0]}
                    </Badge>
                  </div>
                  <p>
                    <WithCode text={finding.detail} />
                  </p>
                  <p>
                    <strong>What to do:</strong> <WithCode text={finding.fix} />
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState size="compact" icon={<CircleCheck />} title="Nothing to fix">
              Every check on this domain passed.
            </EmptyState>
          )}
        </Card>
      )}
    </PageSection>
  );
}

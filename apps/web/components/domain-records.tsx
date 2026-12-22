'use client';
import { ClipboardList, FileDown, KeyRound, Mail, Share2 } from 'lucide-react';
import { useState } from 'react';
import { date, useAction, useApi } from '../lib/api';
import {
  changeText,
  dnsInstructions,
  instructionsMail,
  isAbsent,
  recordReason,
  type DnsProvider,
} from '../lib/dns-records';
import { downloadFrom } from '../lib/download';
import type { Domain, DomainDetails } from './domain-details';
import { Badge, StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { CopyButton } from './ds/copy-button';
import { DataTable, type TableColumn } from './ds/data-table';
import { ConfirmDialog } from './ds/dialog';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ds/menu';
import { PageSection } from './ds/page-layout';
import { TextLink } from './ds/text-link';
import { toast } from './ds/toast';
import { message, WithCode, words } from './sending-parts';
import styles from './sending.module.css';

type RecordRow = {
  id: string;
  type: string;
  purpose: string;
  name: string;
  value: string;
  status: { label: string; tone: Tone };
  why?: string;
  marks?: string[];
  priority?: number;
  problem?: string | null;
  found?: string[];
  expected?: string | null;
  todo?: string;
  copyName: string;
  copyValue: string;
};

const recordStatus: Record<string, { label: string; tone: Tone }> = {
  not_started: { label: 'Not checked', tone: 'neutral' },
  pending: { label: 'Pending', tone: 'amber' },
  verified: { label: 'Verified', tone: 'sage' },
  failed: { label: 'Failed', tone: 'red' },
  temporary_failure: { label: 'Could not check', tone: 'amber' },
};
const statusOf = (status: string) =>
  recordStatus[status] ?? { label: words(status), tone: 'neutral' as const };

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
          <span className={styles.recordName}>
            {record.purpose}
            {record.marks?.map((mark) => (
              <Badge key={mark}>{mark}</Badge>
            ))}
          </span>
          {record.why && <small>{record.why}</small>}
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

function RecordTable({ records }: { records: RecordRow[] }) {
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
  const text = dnsInstructions(domain.name, allRecords(domain), dns);
  const copy = () =>
    toast
      .promise(navigator.clipboard.writeText(text), {
        loading: 'Copying…',
        success: 'Instructions copied',
        error: 'The instructions could not be copied',
      })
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
          icon={<Mail size={16} />}
          detail="The same message, in your own mail app"
          onSelect={() => location.assign(instructionsMail(domain.name, text))}
        >
          Write an email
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
    why: recordReason(record),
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
      data-tour="domains-records"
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

export function LegacyRecords({ domain }: { domain: Domain }) {
  return (
    <PageSection
      title="DNS records"
      description={`Keep these records in place. Flare checks verified domains hourly. Last checked ${date(domain.checked_at)}.`}
    >
      <RecordTable
        records={domain.records.map((record) => ({
          id: `${record.type}/${record.name}`,
          type: record.type,
          purpose: words(record.purpose),
          name: record.name,
          value: record.value,
          status: record.required
            ? statusOf(record.status)
            : { label: 'Optional', tone: 'neutral' },
          copyName: `Copy ${record.purpose} name`,
          copyValue: `Copy ${record.purpose} record`,
        }))}
      />
    </PageSection>
  );
}

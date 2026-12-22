'use client';
import { Globe, Plus, RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { date, useAction, useApi } from '../lib/api';
import {
  DomainHealth,
  DomainRecords,
  DomainStatus,
  RecordTable,
  statusOf,
  type DomainDetails,
} from './domain-details';
import { Badge, StatusPill } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DataList, DataListItem } from './ds/data-list';
import { TableTitle } from './ds/data-table';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { SettingList } from './ds/form-layout';
import { PageHeader } from './ds/page-header';
import { PageBody, PageSection, SectionCard } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { Stepper, type StepItem } from './ds/stepper';
import { Switch } from './ds/switch';
import { Field, Input } from './ds/text-field';
import { PageTrail } from './page-trail';
import { ListTable, useArrivals, type ListColumn } from './sending-list';
import {
  DetailSkeleton,
  message,
  NotFound,
  ProblemBanner,
  Quiet,
  ReadOnly,
  When,
  words,
} from './sending-parts';
import styles from './sending.module.css';

type Domain = {
  id: string;
  name: string;
  region: string;
  status: string;
  ownership_status?: string;
  readiness?: {
    environment: string;
    blockers?: string[];
    transports?: {
      transport_instance: string;
      provider: string;
      ready: boolean;
      blockers: string[];
      dkim_aligned: boolean | null;
      spf_aligned: boolean | null;
    }[];
  };
  sending: boolean;
  receiving: boolean;
  open_tracking: boolean;
  click_tracking: boolean;
  tracking_subdomain: string;
  enforce_tls: boolean;
  created_at: string;
  checked_at: string | null;
  records: {
    type: string;
    name: string;
    value: string;
    purpose: string;
    status: string;
    required: boolean;
  }[];
};
const regions: Record<string, string> = {
  'us-east-1': 'US East (N. Virginia)',
  'eu-west-1': 'Europe (Ireland)',
  'ap-south-1': 'Asia Pacific (Mumbai)',
};
const domainId = ({ id }: Domain) => id;
const columns: ListColumn<Domain>[] = [
  {
    id: 'name',
    header: 'Domain',
    sortable: true,
    read: (domain) => domain.name,
    cell: (domain) => (
      <TableTitle
        title={domain.name}
        leading={<Globe size={16} aria-hidden="true" className={styles.leading} />}
      />
    ),
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 170,
    sortable: true,
    read: (domain) => domain.status,
    cell: (domain) => <DomainStatus status={domain.status} />,
  },
  {
    id: 'capabilities',
    header: 'Capabilities',
    width: 190,
    cell: (domain) => (
      <span className={styles.tags}>
        {domain.sending && <Badge>Sending</Badge>}
        {domain.receiving && <Badge>Receiving</Badge>}
      </span>
    ),
  },
  {
    id: 'region',
    header: 'Region',
    width: 200,
    sortable: true,
    read: (domain) => regions[domain.region] ?? domain.region,
    cell: (domain) => regions[domain.region] ?? domain.region,
  },
  {
    id: 'created_at',
    header: 'Added',
    width: 150,
    sortable: true,
    firstSort: 'descending',
    read: (domain) => Date.parse(domain.created_at),
    cell: (domain) => <When at={domain.created_at} />,
  },
];

export function Domains({ id, writable }: { id?: string; writable: boolean }) {
  return id ? (
    <DomainDetail key={id} id={id} writable={writable} />
  ) : (
    <DomainList writable={writable} />
  );
}

function DomainList({ writable }: { writable: boolean }) {
  const query = useApi<Domain[]>('domains', 10000);
  const arrived = useArrivals(query.data, domainId);
  const [adding, setAdding] = useState(false);
  return (
    <PageBody>
      <PageHeader
        title="Domains"
        description="Send from a domain your recipients recognize and trust."
        primary={
          writable
            ? {
                label: 'Add domain',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: () => setAdding(true),
              }
            : undefined
        }
      />
      {!writable && (
        <ReadOnly>
          You can read every domain and its DNS records here. Changes need the editor, admin or
          owner role.
        </ReadOnly>
      )}
      <ListTable
        label="Domains"
        noun="domains"
        query={query}
        rows={query.data}
        columns={columns}
        rowId={domainId}
        rowName={(domain) => domain.name}
        rowHref={(domain) => `/domains/${domain.id}`}
        arrived={arrived}
        searchLabel="Search domains…"
        searchText={(domain) =>
          `${domain.name} ${words(domain.status)} ${domain.region} ${regions[domain.region] ?? ''}`
        }
        empty={
          <EmptyState
            picture={<EmptyPicture name="domains" />}
            title="No domain yet"
            action={
              writable && (
                <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
                  Add your first domain
                </Button>
              )
            }
          >
            Add a domain you own and publish its DNS records, then you can send from it.
          </EmptyState>
        }
      />
      {Boolean(query.data?.length) && (
        <Quiet>
          Verify your DNS records before sending. Open and click tracking are off until you enable
          them.
        </Quiet>
      )}
      <AddDomain open={adding} onOpenChange={setAdding} />
    </PageBody>
  );
}

function AddDomain({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const create = useAction<Domain>('domains', 'POST', false, { successMessage: 'Domain added' });
  const router = useRouter();
  const [name, setName] = useState('');
  const [region, setRegion] = useState('us-east-1');
  const [problem, setProblem] = useState('');
  const change = (next: boolean) => {
    if (create.isPending) return;
    create.reset();
    setProblem('');
    onOpenChange(next);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return setProblem('Enter the domain you want to send from.');
    create.mutate(
      { name: name.trim(), region },
      { onSuccess: (domain) => router.push(`/domains/${domain.id}`) },
    );
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent>
        <form noValidate className={styles.dialogForm} onSubmit={submit}>
          <DialogHeader
            title="Add a sending domain"
            description="Use a domain or subdomain you own. We’ll generate the DNS records you need."
            closeDisabled={create.isPending}
          />
          <DialogBody>
            <div className={styles.fields}>
              <Field label="Domain name" error={problem}>
                <Input
                  name="name"
                  value={name}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="notifications.yourcompany.com"
                  onChange={(event) => {
                    setName(event.target.value);
                    setProblem('');
                  }}
                />
              </Field>
              <Field label="Region">
                <Select value={region} onValueChange={setRegion}>
                  {Object.entries(regions).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              <ProblemBanner title="The domain was not added" error={create.error} />
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={create.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={create.isPending}>
              Add domain
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const oneDay = 24 * 60 * 60 * 1000;
const alignment = (value: boolean | null | undefined) =>
  value == null ? 'Unknown' : value ? 'Aligned' : 'Not aligned';

function readinessSteps(domain: Domain, now: number) {
  const checked = domain.checked_at ? Date.parse(domain.checked_at) : NaN;
  const known = Number.isFinite(checked);
  const fresh = known && checked <= now && now - checked < oneDay;
  const ownership = domain.ownership_status ?? domain.status;
  const ready = domain.readiness?.transports?.filter((transport) => transport.ready).length ?? 0;
  const steps: (StepItem & { done: boolean })[] = [
    {
      label: 'Domain ownership',
      description: words(ownership),
      done: ownership === 'verified',
    },
    {
      label: 'DNS evidence',
      description: !known
        ? 'Freshness unavailable'
        : fresh
          ? 'DNS evidence less than 24 hours old'
          : 'DNS evidence stale or future dated',
      done: fresh,
    },
    {
      label: 'Provider route',
      description: domain.readiness?.blockers?.length
        ? 'Blocked, see below'
        : ready
          ? `${ready} ${ready === 1 ? 'route passes' : 'routes pass'}`
          : 'No route passes yet',
      done: ready > 0 && !domain.readiness?.blockers?.length,
    },
  ];
  const next = steps.findIndex(({ done }) => !done);
  return { steps, current: next === -1 ? steps.length : next };
}

function DomainReadiness({ domain }: { domain: Domain }) {
  const { readiness } = domain;
  const { steps, current } = readinessSteps(domain, Date.now());
  const transports = readiness?.transports ?? [];
  const blockers = readiness?.blockers ?? [];
  return (
    <SectionCard
      title="Sending readiness"
      description={`DNS checked ${date(domain.checked_at)}`}
      role="region"
      aria-label="Domain sending readiness"
      action={<Badge>{readiness?.environment ?? 'Environment unavailable'}</Badge>}
    >
      <div className={styles.readiness}>
        <Stepper
          label="Steps to send from this domain"
          steps={steps}
          current={current}
          invalid={domain.status === 'failed' || domain.status === 'partially_failed'}
        />
        {!readiness && (
          <Banner tone="amber" title="Transport readiness is unavailable">
            Contact your platform operator before real sending.
          </Banner>
        )}
        {blockers.length > 0 && (
          <ul aria-label="Blockers" className={styles.blockers}>
            {blockers.map((blocker) => (
              <li key={blocker}>Blocked: {blocker.replaceAll('_', ' ')}.</li>
            ))}
          </ul>
        )}
        {transports.length > 0 && (
          <DataList aria-label="Provider routes" className={styles.inset}>
            {transports.map((transport) => (
              <DataListItem
                key={transport.transport_instance}
                title={transport.transport_instance}
                badge={<Badge>{transport.provider}</Badge>}
                detail={[
                  `DKIM: ${alignment(transport.dkim_aligned)}`,
                  `SPF: ${alignment(transport.spf_aligned)}`,
                  ...transport.blockers.map((blocker) => blocker.replaceAll('_', ' ')),
                ].join(' · ')}
                action={
                  <StatusPill tone={transport.ready ? 'sage' : 'amber'}>
                    {transport.ready ? 'Readiness passes' : 'Blocked'}
                  </StatusPill>
                }
              />
            ))}
          </DataList>
        )}
        {readiness && !transports.length && (
          <Quiet>No approved transport readiness is available for this domain.</Quiet>
        )}
        <Quiet>
          {readiness?.environment === 'Development' &&
            'Development checks do not certify Production readiness. '}
          Production requires DNS and transport evidence less than 24 hours old. Flare refreshes
          verified-domain DNS hourly; provider evidence, organization approval, sending limits and
          route assignments are reviewed by your platform operator.
        </Quiet>
      </div>
    </SectionCard>
  );
}

function LegacyRecords({ domain }: { domain: Domain }) {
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

type Setting = 'open_tracking' | 'click_tracking' | 'sending' | 'receiving' | 'enforce_tls';
const tracking: [Setting, string, string][] = [
  ['open_tracking', 'Open tracking', 'Record opens with a signed tracking pixel.'],
  ['click_tracking', 'Click tracking', 'Route HTTP links through signed redirects.'],
];
const delivery: [Setting, string, string][] = [
  ['sending', 'Sending enabled', 'Allow verified addresses on this domain to send.'],
  ['receiving', 'Receiving enabled', 'Publish an MX record for inbound mail.'],
  ['enforce_tls', 'Require TLS', 'Use only transports that guarantee encrypted delivery.'],
];

function DomainSettings({ domain, writable }: { domain: Domain; writable: boolean }) {
  const update = useAction(`domains/${domain.id}`, 'PATCH');
  const [subdomain, setSubdomain] = useState<string>();
  const changing = update.isPending ? (update.variables as Record<string, unknown>) : {};
  const switches = (settings: [Setting, string, string][]) => (
    <SettingList className={styles.switches}>
      {settings.map(([key, label, description]) => (
        <Switch
          key={key}
          label={label}
          description={description}
          checked={key in changing ? Boolean(changing[key]) : domain[key]}
          disabled={!writable || update.isPending}
          onCheckedChange={(checked) => update.mutate({ [key]: checked })}
        />
      ))}
    </SettingList>
  );
  return (
    <PageSection
      title="Settings"
      description={
        writable
          ? 'Any change sets the domain back to pending. Sending resumes once its DNS records are checked again.'
          : 'Changes need the editor, admin or owner role.'
      }
    >
      <ProblemBanner title="The change was not saved" error={update.error} />
      <div className={styles.pair}>
        <SectionCard
          title="Tracking"
          description="Use a branded tracking domain to measure engagement."
        >
          <div className={styles.fields}>
            {switches(tracking)}
            <form
              className={styles.inline}
              onSubmit={(event) => {
                event.preventDefault();
                if (subdomain === undefined) return;
                update.mutate(
                  { tracking_subdomain: subdomain },
                  { onSuccess: () => setSubdomain(undefined) },
                );
              }}
            >
              <Field label="Tracking subdomain">
                <Input
                  name="tracking_subdomain"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={subdomain ?? domain.tracking_subdomain}
                  disabled={!writable}
                  suffix={`.${domain.name}`}
                  onChange={(event) => setSubdomain(event.target.value)}
                />
              </Field>
              {writable && (
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  loading={update.isPending && 'tracking_subdomain' in changing}
                  disabled={subdomain === undefined || subdomain === domain.tracking_subdomain}
                >
                  Save tracking domain
                </Button>
              )}
            </form>
          </div>
        </SectionCard>
        <SectionCard title="Delivery" description="What this domain may do.">
          {switches(delivery)}
        </SectionCard>
      </div>
    </PageSection>
  );
}

function DomainDetail({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<Domain>(`domains/${id}`, 5000);
  const details = useApi<DomainDetails>(`platform/domains/${id}`, 5000);
  const verify = useAction(
    `${details.data ? 'platform/' : ''}domains/${id}/verify`,
    'POST',
    false,
    {
      successMessage: 'Domain verification checked',
    },
  );
  if (query.isPending) return <DetailSkeleton aside={false} label="Loading the domain" />;
  const domain = query.data;
  if (!domain)
    return (
      <PageBody>
        <PageHeader title="Domain" />
        <NotFound
          title="This domain could not be loaded"
          error={query.error}
          back={{ label: 'All domains', href: '/domains' }}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </PageBody>
    );
  const status = details.data?.status ?? domain.status;
  const check = {
    label: 'Verify DNS records',
    icon: <RefreshCw size={16} aria-hidden="true" />,
    loading: verify.isPending,
    onSelect: () => verify.mutate({}),
  };
  return (
    <PageBody>
      <PageTrail items={[{ label: domain.name }]} />
      <PageHeader
        title={domain.name}
        status={<DomainStatus status={status} />}
        description={
          status === 'verified'
            ? 'Every required record is in place. Keep them published.'
            : 'Publish these records with your DNS provider, then verify.'
        }
        primary={writable && status !== 'verified' ? check : undefined}
        actions={writable && status === 'verified' ? [check] : []}
      />
      {!writable && (
        <ReadOnly>
          You can read and copy the DNS records. Verifying and changing this domain needs the
          editor, admin or owner role.
        </ReadOnly>
      )}
      {Boolean(verify.error) && (
        <Banner tone="red" title="Verification did not finish">
          {message(verify.error)}
        </Banner>
      )}
      <ProblemBanner
        title="Refresh failed, showing the last loaded version"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
      <DomainReadiness domain={domain} />
      {details.data ? (
        <>
          <DomainRecords domain={details.data} writable={writable} />
          <DomainHealth id={id} />
        </>
      ) : (
        !details.isPending && <LegacyRecords domain={domain} />
      )}
      <DomainSettings domain={domain} writable={writable} />
    </PageBody>
  );
}

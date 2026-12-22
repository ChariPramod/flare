'use client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  ArrowUpToLine,
  Boxes,
  Download,
  FileText,
  Globe,
  History,
  KeyRound,
  Plug,
  Send,
  Settings,
  ShieldBan,
  ShieldCheck,
  UserRound,
  UsersRound,
  Webhook,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, useApi, type Session } from '../lib/api';
import { downloadFrom } from '../lib/download';
import { ActivityFeed } from './ds/activity-feed';
import { Button } from './ds/button';
import { DateRangePicker } from './ds/date-picker';
import { localToday } from './ds/dates';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { SectionCard } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { SkeletonRow, SkeletonSwap } from './ds/skeleton';
import { toast } from './ds/toast';
import { AppliedFilter } from './ds/filter-chip';
import { readRange, rangeTimes } from './operations/address';
import { writeAddress, type CursorPage } from './sending-list';
import { message, ProblemBanner } from './sending-parts';
import { auditKinds, tellByDay, type AuditEntry } from './settings-audit';
import styles from './settings.module.css';

const icons: Record<string, LucideIcon> = {
  api_key: KeyRound,
  automation: Workflow,
  automation_run: Workflow,
  broadcast: Send,
  contact: UserRound,
  contact_import: UserRound,
  contact_property: UserRound,
  domain: Globe,
  environment: Boxes,
  integration: Plug,
  layout: FileText,
  member: UsersRound,
  mfa: ShieldCheck,
  publication: ArrowUpToLine,
  segment: UsersRound,
  session: ShieldCheck,
  settings: Settings,
  subscribers: UserRound,
  suppression: ShieldBan,
  suppressions: ShieldBan,
  template: FileText,
  translation: FileText,
  webhook: Webhook,
  workflow: Workflow,
  workflow_run: Workflow,
};
const everything = 'all';
const pageSize = 15;
type Named = { id: string; name: string };

export function AuditLog({ session }: { session: Session }) {
  const team = useApi<Named[]>('team');
  const keys = useQuery({
    queryKey: ['api', 'platform/api-keys'],
    queryFn: () => api<{ data: Named[] }>('platform/api-keys'),
    enabled: session.principal.role !== 'viewer',
    retry: false,
  });
  const params = useSearchParams();
  const kind = params.get('action')?.replace(/\*$/, '') || everything;
  const actor = params.get('actor_id') || everything;
  const object = params.get('resource_id') ?? '';
  const range = readRange(params);
  const [saving, setSaving] = useState(false);
  const filters = {
    ...(kind !== everything && { action: `${kind}*` }),
    ...(actor !== everything && { actor_id: actor }),
    ...(object && { resource_id: object }),
    ...(range && rangeTimes(range, new Date(`${range.end}T23:59:59.999`))),
  };
  const filtered = Object.keys(filters).length > 0;
  const audit = useInfiniteQuery({
    queryKey: ['api', 'platform/audit-logs', filters],
    queryFn: ({ pageParam, signal }) =>
      api<CursorPage<AuditEntry>>(
        `platform/audit-logs?${new URLSearchParams({ ...filters, limit: String(pageSize), ...(pageParam && { after: pageParam }) })}`,
        'GET',
        undefined,
        undefined,
        signal,
      ),
    initialPageParam: '',
    getNextPageParam: (page) => (page.has_more ? page.data.at(-1)?.id : undefined),
    retry: false,
  });
  const people = team.data ?? [session.user];
  const rows = audit.data?.pages.flatMap(({ data }) => data) ?? [];
  const choose = (key: string, value: string) =>
    writeAddress('', { [key]: value === everything ? '' : value });
  const clear = () =>
    writeAddress('', { action: '', actor_id: '', resource_id: '', from: '', to: '' });
  const knownKind = kind === everything || auditKinds.some(({ value }) => value === kind);
  const knownActor =
    actor === everything || [...people, ...(keys.data?.data ?? [])].some(({ id }) => id === actor);
  const actorName = rows.find((row) => row.actor.id === actor)?.actor.name;
  const objectName = rows.find((row) => row.resource?.name)?.resource?.name;
  const save = async () => {
    setSaving(true);
    try {
      await downloadFrom(
        `platform/audit-logs/export?${new URLSearchParams(filters)}`,
        'flare-audit-log.csv',
      );
    } catch (error) {
      toast.error('The export did not work', { description: message(error) });
    } finally {
      setSaving(false);
    }
  };
  return (
    <SectionCard
      id="audit-log"
      role="region"
      aria-label="Audit log"
      title="Changes"
      data-tour="audit-log"
      action={
        <Button
          size="sm"
          variant="outline"
          leading={<Download size={16} aria-hidden="true" />}
          loading={saving}
          disabled={!rows.length}
          onClick={() => void save()}
        >
          Export CSV
        </Button>
      }
    >
      <div role="group" aria-label="Filter the audit log" className={styles.filters}>
        <Select
          size="sm"
          aria-label="Type of change"
          className={styles.filter}
          value={kind}
          onValueChange={(value) => choose('action', value)}
        >
          <SelectItem value={everything}>Every change</SelectItem>
          {!knownKind && <SelectItem value={kind}>{kind}</SelectItem>}
          {auditKinds.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </Select>
        <Select
          size="sm"
          aria-label="Who made the change"
          className={styles.filter}
          value={actor}
          onValueChange={(value) => choose('actor_id', value)}
        >
          <SelectItem value={everything}>Everyone</SelectItem>
          {!knownActor && <SelectItem value={actor}>{actorName ?? 'One person or key'}</SelectItem>}
          {people.map(({ id, name }) => (
            <SelectItem key={id} value={id}>
              {name}
            </SelectItem>
          ))}
          {keys.data?.data.map(({ id, name }) => (
            <SelectItem key={id} value={id}>
              {`API key “${name}”`}
            </SelectItem>
          ))}
        </Select>
        <span className={styles.period}>
          <DateRangePicker
            size="sm"
            label="Period"
            placeholder="Any time"
            max={localToday()}
            value={range}
            onValueChange={(next) =>
              writeAddress('', { from: next?.start ?? '', to: next?.end ?? '' })
            }
          />
        </span>
        {object && (
          <AppliedFilter name="About" onRemove={() => choose('resource_id', '')}>
            {objectName ?? `${object.slice(0, 8)}…`}
          </AppliedFilter>
        )}
        {filtered && (
          <Button size="sm" variant="ghost" onClick={clear}>
            Clear
          </Button>
        )}
      </div>
      <SkeletonSwap
        loading={audit.isPending}
        label="Loading the audit log"
        skeleton={
          <div className={styles.loading}>
            {Array.from({ length: 5 }, (_, index) => (
              <SkeletonRow key={index} columns={2} />
            ))}
          </div>
        }
      >
        {audit.error && !rows.length ? (
          <EmptyState
            kind="failure"
            size="compact"
            picture={<EmptyPicture name="events" />}
            title="The audit log could not be loaded"
            action={
              <Button
                size="sm"
                variant="outline"
                loading={audit.isFetching}
                onClick={() => void audit.refetch()}
              >
                Retry
              </Button>
            }
          >
            {message(audit.error)}
          </EmptyState>
        ) : !rows.length ? (
          filtered ? (
            <EmptyState
              kind="no-results"
              size="compact"
              picture={<EmptyPicture name="search" />}
              title="No change matches"
              action={
                <Button size="sm" variant="outline" onClick={clear}>
                  Show every change
                </Button>
              }
            >
              Try another person, type or period.
            </EmptyState>
          ) : (
            <EmptyState
              size="compact"
              icon={<History size={18} aria-hidden="true" />}
              title="Nothing has changed yet"
            >
              When someone creates a key, invites a person or edits a campaign, it is written here.
            </EmptyState>
          )
        ) : (
          <>
            <ProblemBanner
              title={
                audit.isFetchNextPageError
                  ? 'Older changes could not be loaded'
                  : 'The audit log could not be refreshed'
              }
              error={audit.error}
              busy={audit.isFetching}
              onRetry={() =>
                void (audit.isFetchNextPageError ? audit.fetchNextPage() : audit.refetch())
              }
            />
            <ActivityFeed
              icons="tile"
              groups={tellByDay(rows, new Date()).map(({ label, items }) => ({
                label,
                items: items.map((item) => {
                  const Icon = icons[item.kind] ?? History;
                  return {
                    id: item.id,
                    icon: <Icon size={16} />,
                    failed: item.failed,
                    time: item.time,
                    dateTime: item.dateTime,
                    href: item.href,
                    text: (
                      <>
                        <span className={styles.ink}>{item.who}</span> {item.what}
                        {item.times > 1 && (
                          <span className={styles.times}> · {item.times} times</span>
                        )}
                      </>
                    ),
                  };
                }),
              }))}
            />
            {audit.hasNextPage && (
              <div className={styles.more}>
                <Button
                  size="sm"
                  variant="ghost"
                  loading={audit.isFetchingNextPage}
                  onClick={() => void audit.fetchNextPage()}
                >
                  Show older changes
                </Button>
              </div>
            )}
          </>
        )}
      </SkeletonSwap>
    </SectionCard>
  );
}

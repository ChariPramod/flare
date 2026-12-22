'use client';
import {
  ArrowUpToLine,
  Boxes,
  FileText,
  Globe,
  History,
  KeyRound,
  Plug,
  Send,
  ShieldBan,
  ShieldCheck,
  UserRound,
  UsersRound,
  Webhook,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useApi, type Session } from '../lib/api';
import { suspensionReason, type SendingPolicy } from '../lib/campaign-home';
import { DeliveryMode } from './delivery-mode';
import { ActivityFeed } from './ds/activity-feed';
import { Avatar } from './ds/avatar';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { PageHeader } from './ds/page-header';
import { PageBody, SectionCard } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { SkeletonRow, SkeletonSwap } from './ds/skeleton';
import { roleLabel, roles } from './navigation';
import { message, ProblemBanner } from './sending-parts';
import { kindLabel, kindOf, tellByDay, type AuditEntry } from './settings-audit';
import { TwoFactor } from './settings-two-factor';
import styles from './settings.module.css';

export function AccountSettings({ session }: { session: Session }) {
  const policy = useApi<SendingPolicy>('sending-policy', 30000);
  return (
    <PageBody width="form">
      <PageHeader
        title="Settings"
        description="Your account, how email leaves, and who did what."
      />
      {policy.data?.state === 'suspended' && (
        <section aria-label="Sending is paused">
          <Banner tone="amber" title="Sending is paused">
            The hosting team paused sending for your workspace. Contact them to resume.
            {policy.data.suspension_reason && (
              <> Reason: {suspensionReason(policy.data.suspension_reason)}</>
            )}
          </Banner>
        </section>
      )}
      <Profile session={session} />
      <TwoFactor enabled={session.user.mfa_enabled} />
      <div id="sending" className={styles.anchor}>
        <DeliveryMode session={session} />
      </div>
      <AuditLog session={session} />
    </PageBody>
  );
}

function Profile({ session }: { session: Session }) {
  const { user, principal, organizations } = session;
  const workspace = organizations.find(({ id }) => id === principal.orgId);
  return (
    <SectionCard id="profile" title="Profile" className={styles.anchor}>
      <div className={styles.person}>
        <Avatar name={user.name} size="lg" decorative />
        <div>
          <p className={styles.name}>{user.name}</p>
          <p className={styles.quiet}>{user.email}</p>
        </div>
      </div>
      <KeyValueList>
        {workspace && <KeyValue label="Workspace">{workspace.name}</KeyValue>}
        <KeyValue label="Role">
          <span className={styles.value}>
            {roleLabel(principal.role)}
            <span className={styles.quiet}>{roles[principal.role]?.help}</span>
          </span>
        </KeyValue>
      </KeyValueList>
    </SectionCard>
  );
}

const icons: Record<string, LucideIcon> = {
  api_key: KeyRound,
  automation: Workflow,
  broadcast: Send,
  contact: UserRound,
  domain: Globe,
  environment: Boxes,
  integration: Plug,
  layout: FileText,
  member: UsersRound,
  mfa: ShieldCheck,
  publication: ArrowUpToLine,
  session: ShieldCheck,
  suppression: ShieldBan,
  template: FileText,
  translation: FileText,
  webhook: Webhook,
  workflow: Workflow,
};
const everything = 'all';
const step = 15;
type Named = { id: string; name: string };

function AuditLog({ session }: { session: Session }) {
  const audit = useApi<AuditEntry[]>('audit-logs');
  const team = useApi<Named[]>('team');
  const keys = useApi<Named[]>('api-keys');
  const [kind, setKind] = useState(everything);
  const [room, setRoom] = useState(step);
  const people = [...(team.data ?? []), session.user].map(({ id, name }) => [id, name] as const);
  const keyNames = (keys.data ?? []).map(({ id, name }) => [id, name] as const);
  const actors = new Map([
    ...keyNames.map(([id, name]) => [id, `API key “${name}”`] as const),
    ...people,
  ]);
  const names = new Map([...keyNames, ...people]);
  const rows = audit.data ?? [];
  const found = [...new Set(rows.map(({ action }) => kindOf(action)))].sort((a, b) =>
    kindLabel(a).localeCompare(kindLabel(b)),
  );
  const chosen = found.includes(kind) ? kind : everything;
  const matching = rows.filter(({ action }) => chosen === everything || kindOf(action) === chosen);
  const days = tellByDay(matching.slice(0, room), actors, names, new Date());
  return (
    <SectionCard
      id="audit-log"
      role="region"
      aria-label="Audit log"
      title="Audit log"
      className={styles.anchor}
      description="The latest 100 changes people and API keys made in this workspace."
      action={
        found.length > 1 && (
          <Select
            size="sm"
            aria-label="Type of change"
            className={styles.filter}
            value={chosen}
            onValueChange={(next) => {
              setKind(next);
              setRoom(step);
            }}
          >
            <SelectItem value={everything}>Every change</SelectItem>
            {found.map((name) => (
              <SelectItem key={name} value={name}>
                {kindLabel(name)}
              </SelectItem>
            ))}
          </Select>
        )
      }
    >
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
          <EmptyState
            size="compact"
            icon={<History size={18} aria-hidden="true" />}
            title="Nothing has changed yet"
          >
            When someone creates a key, invites a person or edits a campaign, it is written here.
          </EmptyState>
        ) : (
          <>
            <ProblemBanner
              title="The audit log could not be refreshed"
              error={audit.error}
              busy={audit.isFetching}
              onRetry={() => void audit.refetch()}
            />
            <ActivityFeed
              icons="tile"
              groups={days.map(({ label, items }) => ({
                label,
                items: items.map((item) => {
                  const Icon = icons[item.kind] ?? History;
                  return {
                    id: item.id,
                    icon: <Icon size={16} />,
                    failed: item.failed,
                    time: item.time,
                    dateTime: item.dateTime,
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
            {matching.length > room && (
              <div className={styles.more}>
                <Button size="sm" variant="ghost" onClick={() => setRoom(room + step)}>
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

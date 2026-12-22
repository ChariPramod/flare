'use client';

import {
  ArrowUpRight,
  Bell,
  FileText,
  FolderInput,
  Globe,
  Images,
  Inbox,
  KeyRound,
  Languages,
  Layers,
  LayoutTemplate,
  ListChecks,
  Mail,
  MailOpen,
  MailX,
  MessagesSquare,
  PanelsTopLeft,
  Plug,
  ScrollText,
  Send,
  ShieldBan,
  Tags,
  UserRound,
  Users,
  UsersRound,
  Webhook,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { isMissing, useApi } from '../lib/api';
import {
  countText,
  hrefOf,
  kindNames,
  splitConnections,
  type Connection,
  type ConnectionKind,
  type Connections as Connected,
  type ObjectKind,
} from '../lib/connections';
import styles from './connections.module.css';
import { StatusPill, type Tone } from './ds/badge';
import { Button } from './ds/button';
import { SectionCard } from './ds/page-layout';
import { Skeleton } from './ds/skeleton';
import { TextLink } from './ds/text-link';

export const kindIcons: Record<ConnectionKind, LucideIcon> = {
  email: Mail,
  contact: UserRound,
  domain: Globe,
  'api-key': KeyRound,
  webhook: Webhook,
  template: LayoutTemplate,
  broadcast: Send,
  automation: Zap,
  workflow: Workflow,
  subscriber: Users,
  topic: Layers,
  layout: PanelsTopLeft,
  integration: Plug,
  image: Images,
  inbox: MessagesSquare,
  inbound: MailOpen,
  suppression: ShieldBan,
  segment: Tags,
  list: ListChecks,
  'audience-topic': Bell,
  log: ScrollText,
  'webhook-delivery': Webhook,
  'automation-run': Zap,
  'workflow-run': Workflow,
  'inbox-thread': Inbox,
  'dmarc-report': FileText,
  translation: Languages,
  'receiving-rule': FolderInput,
  'dead-letter': MailX,
  person: UsersRound,
};

const good = /^(verified|delivered|active|enabled|sent|succeeded|completed|published|open|2\d\d)$/;
const bad = /^(failed|bounced|complained|revoked|disabled|suppressed|error|expired|dead|[45]\d\d)$/;
const busy = /^(queued|sending|scheduled|running|processing|retrying|waiting)$/;
export function connectionTone(status: string): Tone {
  if (good.test(status)) return 'sage';
  if (bad.test(status)) return 'red';
  return busy.test(status) ? 'blue' : 'neutral';
}

export const statusWords = (status: string) => {
  const words = status.replaceAll('_', ' ').replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export function Connections({
  kind,
  id,
  title = 'Connected to',
  skip = [],
  missing: hints = {},
  className,
}: {
  kind: ObjectKind;
  id: string;
  title?: ReactNode;
  skip?: ConnectionKind[];
  missing?: Partial<Record<ConnectionKind, { text: string; href?: string } | null>>;
  className?: string;
}) {
  const query = useApi<Connected>(`connections/${kind}/${encodeURIComponent(id)}`, 30000);
  if (isMissing(query.error)) return null;
  const { present, missing } = splitConnections(
    (query.data?.data ?? []).filter((item) => !skip.includes(item.kind)),
  );
  const absent = missing.filter((item) => hints[item.kind] !== null);
  return (
    <SectionCard
      title={title}
      className={className}
      role="region"
      aria-label="Connections"
      data-tour="connections"
      note={
        query.data &&
        absent.length > 0 && (
          <span className={styles.missing}>
            Not yet:
            {absent.map((item) => {
              const hint = hints[item.kind];
              return (
                <TextLink
                  key={item.kind}
                  href={hint?.href ?? hrefOf(item.kind, { parent_id: item.parent_id })}
                >
                  {hint?.text ?? kindNames[item.kind][1].toLowerCase().replace('api', 'API')}
                </TextLink>
              );
            })}
          </span>
        )
      }
    >
      {query.data ? (
        present.length ? (
          <ul className={styles.grid}>
            {present.map((item, index) => (
              <ConnectionTile key={`${item.kind}-${item.id ?? index}`} item={item} />
            ))}
          </ul>
        ) : (
          <p className={styles.quiet}>Nothing is connected to this yet.</p>
        )
      ) : query.error ? (
        <div className={styles.problem}>
          <p className={styles.quiet}>The connections could not be loaded.</p>
          <Button
            size="sm"
            variant="outline"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Try again
          </Button>
        </div>
      ) : (
        <div className={styles.grid} aria-busy="true" aria-label="Loading connections">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className={styles.waiting} />
          ))}
        </div>
      )}
    </SectionCard>
  );
}

function ConnectionTile({ item }: { item: Connection }) {
  const Icon = kindIcons[item.kind];
  const [one, many] = kindNames[item.kind];
  const single = item.id !== null;
  const value = single
    ? (item.name ?? item.id)
    : (item.name ?? countText(item, kindNames[item.kind]));
  return (
    <li className={styles.tile}>
      <span className={styles.icon} aria-hidden="true">
        <Icon size={16} strokeWidth={1.6} />
      </span>
      <span className={styles.words}>
        <span className={styles.kind}>{single ? one : many}</span>
        <Link href={hrefOf(item.kind, item)} className={styles.name} title={value ?? undefined}>
          {value}
        </Link>
      </span>
      {item.status && (
        <StatusPill tone={connectionTone(item.status)}>{statusWords(item.status)}</StatusPill>
      )}
      <ArrowUpRight size={14} aria-hidden="true" className={styles.arrow} />
    </li>
  );
}

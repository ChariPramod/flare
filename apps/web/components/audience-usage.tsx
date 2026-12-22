'use client';

import { useApi } from '../lib/api';
import {
  countText,
  hrefOf,
  kindNames,
  type Connection,
  type ConnectionKind,
  type Connections as Connected,
  type ObjectKind,
} from '../lib/connections';
import styles from './audience-parts.module.css';
import { Connections } from './connections';
import { TableNumber } from './ds/data-table';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader } from './ds/drawer';
import { Skeleton } from './ds/skeleton';
import { TextLink } from './ds/text-link';

type AudienceKind = Extract<ObjectKind, 'list' | 'segment' | 'audience-topic'>;
type CheckedKind = AudienceKind | 'image';
type Named = { id: string; name: string };
const users = new Set<ConnectionKind>(['broadcast', 'automation', 'template', 'layout']);
const over = new Set(['sent', 'canceled', 'cancelled', 'failed']);

export function PeopleCount({ filter }: { filter: Record<string, string> }) {
  const { data, isPending } = useApi<{ total: number }>(
    `platform/contacts?${new URLSearchParams({ include: 'total', limit: '1', ...filter })}`,
  );
  if (isPending) return <Skeleton shape="text" width={32} />;
  return <TableNumber value={data?.total ?? null} />;
}

export function stillUsedBy(data: Connection[]) {
  return data.filter(
    ({ kind, id, count, status }) =>
      users.has(kind) && (id ? !over.has(status ?? '') : Boolean(count)),
  );
}

const words = {
  image: ['No template or draft shows it.', 'image'],
  list: ['No draft, planned campaign or automation uses it.', 'audience'],
  segment: ['No draft or planned campaign uses it.', 'audience'],
  'audience-topic': ['No draft, planned campaign or automation uses it.', 'topic'],
} satisfies Record<CheckedKind, [unused: string, other: string]>;

export function UsedBeforeDelete({ kind, id }: { kind: CheckedKind; id: string }) {
  const [unused, other] = words[kind];
  const query = useApi<Connected>(`connections/${kind}/${id}`);
  if (query.isPending) return <span className={styles.used}>Checking where it is used…</span>;
  if (!query.data)
    return <span className={styles.used}>Flare could not check where it is used.</span>;
  const found = stillUsedBy(query.data.data);
  if (!found.length) return <span className={styles.used}>{unused}</span>;
  return (
    <span className={styles.used} data-warn="">
      Still used by{' '}
      {found.map((item, index) => (
        <span key={item.id ?? item.kind}>
          {index > 0 && (index === found.length - 1 ? ' and ' : ', ')}
          <TextLink href={hrefOf(item.kind, item)}>
            {item.name ?? countText(item, kindNames[item.kind])}
          </TextLink>
        </span>
      ))}
      . Give {found.length === 1 ? 'it' : 'them'} another {other} first.
    </span>
  );
}

export function AudienceUsage({
  kind,
  item,
  open,
  onClose,
}: {
  kind: AudienceKind;
  item: Named | null;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Drawer open={open} onOpenChange={(next) => !next && onClose()}>
      <DrawerContent aria-describedby={undefined}>
        <DrawerHeader title="Where it is used" description={item?.name} />
        <DrawerBody>
          {item && <Connections kind={kind} id={item.id} title={item.name} />}
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

'use client';
import { isMissing, useApi } from '../../lib/api';
import { hrefOf, kindNames, type ObjectKind } from '../../lib/connections';
import { StatusPill } from '../ds/badge';
import { TableTitle } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { PageSection } from '../ds/page-layout';
import { TextLink } from '../ds/text-link';
import { ListTable, type ListColumn } from '../sending-list';
import { words } from '../sending-parts';
import styles from './settings-parts.module.css';

type Found = { id: string; status: string | null };
type Row = { kind: ObjectKind; name: string; in: Record<string, Found | null | undefined> };
type Comparison = {
  environments: { id: string; name: string; production: boolean }[];
  data: Row[];
  truncated?: ObjectKind[];
};

export function EnvironmentContents({ here }: { here: string }) {
  const query = useApi<Comparison>('environments/comparison');
  if (isMissing(query.error)) return null;
  const environments = query.data?.environments ?? [];
  const rows = query.data?.data.filter((row) => environments.some(({ id }) => !row.in[id]));
  const columns: ListColumn<Row>[] = [
    {
      id: 'name',
      header: 'Name',
      sortable: true,
      read: ({ name }) => name,
      cell: (row) => <TableTitle title={row.name} detail={kindNames[row.kind]?.[0] ?? row.kind} />,
    },
    ...environments.map(({ id, name }): ListColumn<Row> => ({
      id,
      header: name,
      width: 200,
      sortable: true,
      read: (row) => (row.in[id] ? 1 : 0),
      cell: (row) => {
        const found = row.in[id];
        if (!found) return <span className={styles.absent}>Not there</span>;
        if (id !== here)
          return found.status ? <StatusPill>{words(found.status)}</StatusPill> : 'Yes';
        return (
          <TextLink variant="standalone" href={hrefOf(row.kind, { id: found.id, name: row.name })}>
            Open
          </TextLink>
        );
      },
    })),
  ];
  return (
    <PageSection
      title="Only in one of them"
      description={
        query.data?.truncated?.length
          ? 'Compared by name. There are more than 200 of some kinds, so this list is not complete.'
          : 'Domains, API keys, webhooks, templates, layouts, topics and workflows that the other environment does not have, by name.'
      }
    >
      <ListTable
        tour="environments-missing"
        label="Only in one environment"
        noun="items"
        lines={2}
        query={query}
        rows={rows}
        columns={columns}
        rowId={({ kind, name }) => `${kind}:${name}`}
        rowName={({ name }) => name}
        searchLabel="Search names…"
        searchText={({ kind, name }) => `${name} ${kindNames[kind]?.[0] ?? kind}`}
        empty={
          <EmptyState picture={<EmptyPicture name="events" />} title="Both have the same things">
            Every domain, key, webhook, template, layout, topic and workflow exists in both
            environments.
          </EmptyState>
        }
      />
    </PageSection>
  );
}

'use client';

import { Download, Plus, Users } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { Avatar } from '../../../components/ds/avatar';
import { StatusPill, type Tone } from '../../../components/ds/badge';
import { BulkAction, BulkBar } from '../../../components/ds/bulk-bar';
import { Button } from '../../../components/ds/button';
import {
  DataTable,
  TableNumber,
  TableTitle,
  type TableColumn,
  type TableSelection,
  type TableSort,
} from '../../../components/ds/data-table';
import { EmptyState } from '../../../components/ds/empty-state';
import { FilterChip, FilterChips } from '../../../components/ds/filter-chip';
import { Pagination } from '../../../components/ds/pagination';
import { selectedCount, sortRows } from '../../../components/ds/table-logic';
import { TableSearch, TableToolbar } from '../../../components/ds/table-toolbar';
import { Specimen, State } from '../specimen';
import { bulkActions, CampaignsList } from './data-campaigns';
import { campaignColumns, campaigns, type Campaign } from './data-sample';
import styles from './data.module.css';
import { Themes } from './display-themes';

type Contact = {
  id: string;
  name: string;
  email: string;
  status: string;
  tone: Tone;
  opened: number;
  clicked: number;
  added: string;
};
const contacts: Contact[] = (
  [
    ['Nadia Ferro', 'nadia@hollowoak.example', 'Subscribed', 'sage', 24, 9, 21],
    ['Owen Hartwell', 'owen@fernhill.example', 'Subscribed', 'sage', 118, 41, 20],
    ['Priya Venn', 'priya@lakeside.example', 'Waiting', 'amber', 0, 0, 20],
    ['Jonas Wick', 'jonas@tidewater.example', 'Subscribed', 'sage', 7, 2, 19],
    ['Amara Dell', 'amara@brightmoor.example', 'Bounced', 'red', 0, 0, 18],
  ] as const
).map(([name, email, status, tone, opened, clicked, day]) => ({
  id: email,
  name,
  email,
  status,
  tone,
  opened,
  clicked,
  added: `Oct ${day}, 2026`,
}));
const contactColumns: (TableColumn<Contact> & { value: (row: Contact) => string | number })[] = [
  {
    id: 'name',
    header: 'Contact',
    sortable: true,
    value: (row) => row.name,
    cell: (row) => (
      <TableTitle title={row.name} leading={<Avatar name={row.name} size="sm" decorative />} />
    ),
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    value: (row) => row.status,
    cell: (row) => <StatusPill tone={row.tone}>{row.status}</StatusPill>,
  },
  {
    id: 'opened',
    header: 'Opened',
    kind: 'number',
    width: 96,
    sortable: true,
    value: (row) => row.opened,
    cell: (row) => <TableNumber value={row.opened} />,
  },
];
const wideColumns: typeof contactColumns = [
  contactColumns[0]!,
  {
    id: 'email',
    header: 'Email',
    width: 220,
    value: (row) => row.email,
    cell: (row) => row.email,
  },
  ...contactColumns.slice(1),
  {
    id: 'added',
    header: 'Added',
    kind: 'number',
    width: 140,
    sortable: true,
    value: (row) => row.added,
    cell: (row) => row.added,
  },
];

function Contacts({
  columns = contactColumns,
  picked = [],
  rows = contacts,
  start = null,
  ...rest
}: Partial<Omit<ComponentProps<typeof DataTable<Contact>>, 'columns'>> & {
  columns?: typeof contactColumns;
  picked?: string[];
  start?: TableSort | null;
}) {
  const [sort, setSort] = useState(start);
  const [selection, setSelection] = useState<TableSelection>({ ids: new Set(picked) });
  const read = columns.find(({ id }) => id === sort?.column)?.value;
  return (
    <DataTable
      label="Contacts"
      noun="contacts"
      rowId={(row) => row.id}
      rowName={(row) => row.name}
      sort={sort}
      onSortChange={setSort}
      selection={selection}
      onSelectionChange={setSelection}
      {...rest}
      columns={columns}
      rows={sort && read ? sortRows(rows, sort.direction, read) : rows}
    />
  );
}

function WholePage() {
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<TableSelection>({
    ids: new Set(campaigns.slice(0, 5).map(({ id }) => id)),
  });
  const [status, setStatus] = useState('all');
  const rows = status === 'all' ? campaigns : campaigns.filter((row) => row.status === status);
  return (
    <DataTable<Campaign>
      label="All campaigns"
      noun="campaigns"
      columns={campaignColumns.slice(0, 5)}
      rows={rows.slice((page - 1) * 5, page * 5)}
      rowId={(row) => row.id}
      rowName={(row) => row.name}
      total={rows.length}
      lines={2}
      selection={selection}
      onSelectionChange={setSelection}
      bulkActions={bulkActions}
      toolbar={
        <TableToolbar>
          <FilterChips label="Status">
            {(['all', 'sent', 'scheduled', 'draft'] as const).map((value) => (
              <FilterChip
                key={value}
                selected={status === value}
                count={
                  value === 'all'
                    ? campaigns.length
                    : campaigns.filter((row) => row.status === value).length
                }
                onSelectedChange={() => {
                  setStatus(value);
                  setPage(1);
                  setSelection({ ids: new Set() });
                }}
              >
                {value[0]!.toUpperCase() + value.slice(1)}
              </FilterChip>
            ))}
          </FilterChips>
        </TableToolbar>
      }
      footer={
        <Pagination
          page={page}
          total={rows.length}
          pageSize={5}
          selected={selectedCount(selection, rows.length)}
          onPageChange={setPage}
        />
      }
    />
  );
}

function Waiting() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  return (
    <div className={styles.stack}>
      <Contacts
        columns={wideColumns}
        loading={loading}
        refreshing={refreshing}
        skeletonRows={contacts.length}
        toolbar={
          <TableToolbar
            search={
              <TableSearch
                label="Search contacts"
                shortcut={null}
                value={search}
                onValueChange={setSearch}
              />
            }
          />
        }
      />
      <div className={styles.controls}>
        <Button size="sm" variant="outline" onClick={() => setLoading(!loading)}>
          {loading ? 'The rows arrive' : 'First load again'}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => setRefreshing(!refreshing)}
        >
          {refreshing ? 'The refresh ends' : 'Refresh'}
        </Button>
      </div>
    </div>
  );
}

function Arriving() {
  const [count, setCount] = useState(2);
  const [arrived, setArrived] = useState<ReadonlySet<string>>(new Set());
  const rows = contacts.slice(contacts.length - count);
  return (
    <div className={styles.rising}>
      <Contacts rows={rows} columns={wideColumns} arrived={arrived} />
      <div className={styles.controls}>
        <Button
          size="sm"
          variant="outline"
          disabled={count === contacts.length}
          onClick={() => {
            setArrived(new Set([contacts[contacts.length - count - 1]!.id]));
            setCount(count + 1);
          }}
        >
          Next row arrives
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setArrived(new Set());
            setCount(2);
          }}
        >
          Start again
        </Button>
      </div>
    </div>
  );
}

function RisingBar() {
  const [count, setCount] = useState(3);
  return (
    <div className={styles.rising}>
      <BulkBar count={count} onClear={() => setCount(0)}>
        <BulkAction icon={<Plus aria-hidden="true" />}>Add to list</BulkAction>
        <BulkAction icon={<Download aria-hidden="true" />}>Export</BulkAction>
      </BulkBar>
      <div className={styles.controls}>
        <Button size="sm" variant="outline" onClick={() => setCount(count + 1)}>
          Tick one more
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setCount(0)}>
          Untick all
        </Button>
      </div>
    </div>
  );
}

function Pages({ start = 1, total = 240 }: { start?: number; total?: number }) {
  const [page, setPage] = useState(start);
  const [pageSize, setPageSize] = useState(25);
  return (
    <Pagination
      page={page}
      total={total}
      pageSize={pageSize}
      onPageChange={setPage}
      onPageSizeChange={(size) => {
        setPageSize(size);
        setPage(1);
      }}
    />
  );
}

export function DataTables() {
  return (
    <>
      <Specimen
        title="Campaigns"
        description="The whole table at work. Press / to search, F to add a filter, Escape to let go."
        motion="row hover 100ms · sort arrow 150ms, rows change at once · bar in 200ms ease-out, out 150ms"
        layout="block"
        replay
      >
        <CampaignsList />
      </Specimen>
      <Specimen
        title="Both themes"
        description="Rows that touch join into one block when they are ticked."
        layout="block"
      >
        <Themes>
          <Contacts
            picked={[contacts[0]!.id, contacts[1]!.id, contacts[3]!.id]}
            start={{ column: 'opened', direction: 'descending' }}
            rows={contacts}
            footer={
              <Pagination
                page={1}
                total={11772}
                pageSize={25}
                onPageChange={() => undefined}
                aria-label="Pages of contacts"
              />
            }
          />
        </Themes>
      </Specimen>
      <Specimen
        title="A whole page ticked"
        description="A line offers the rest. Untick the box in the header to close it."
        motion="line opens in 200ms ease-panel, closes in 150ms"
        layout="block"
        replay
      >
        <WholePage />
      </Specimen>
      <Specimen title="Row states" description="One row, five ways." layout="block">
        <div className={styles.rows}>
          {(
            [
              ['Rest', undefined, false],
              ['Hover', 'hover', false],
              ['Focus', 'focus-visible', false],
              ['Ticked', undefined, true],
              ['Ticked, hover', 'hover', true],
            ] as const
          ).map(([label, force, ticked]) => (
            <State key={label} label={label}>
              <div data-force={force} className={styles.forced}>
                <Contacts
                  rows={contacts.slice(0, 1)}
                  picked={ticked ? [contacts[0]!.id] : []}
                  columns={wideColumns.map((column) => ({ ...column, sortable: false }))}
                  rowHref={() => '#row-states'}
                  {...(force === 'focus-visible' && { selection: undefined })}
                />
              </div>
            </State>
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Waiting"
        description="A first load shows rows of the real height. A refresh keeps the old rows."
        motion="skeleton after 300ms, for at least 500ms · refresh bar 1.4s ease-in-out"
        layout="block"
        replay
      >
        <Waiting />
      </Specimen>
      <Specimen
        title="Rows that arrive"
        description="A row that came with the last refresh is tinted once, then rests."
        motion="tint 1200ms ease-in-out"
        layout="block"
        replay
      >
        <Arriving />
      </Specimen>
      <Specimen
        title="Empty table"
        description="Nothing yet, nothing found, nothing loaded."
        layout="block"
      >
        <div className={styles.pair}>
          <Contacts
            rows={[]}
            empty={
              <EmptyState
                icon={<Users />}
                title="No contacts yet"
                action={
                  <Button variant="primary" leading={<Plus size={16} aria-hidden="true" />}>
                    Add contacts
                  </Button>
                }
              >
                Import a file or add people one at a time.
              </EmptyState>
            }
          />
          <Contacts
            rows={[]}
            empty={
              <EmptyState kind="failure" action={<Button variant="outline">Load again</Button>}>
                Your contacts are safe. Try once more.
              </EmptyState>
            }
          />
        </div>
      </Specimen>
      <Specimen
        title="Selection bar"
        description="Rises when the first row is ticked. Only the digits that change move."
        motion="in 200ms ease-out from 12px below · out 150ms ease-soft"
        layout="block"
        replay
      >
        <Themes>
          <RisingBar />
        </Themes>
      </Specimen>
      <Specimen
        title="Pagination"
        description="Click a page, or use the left and right arrows, Home and End."
        layout="block"
      >
        <div className={styles.pages}>
          <Pages />
          <Pages start={6} />
          <Pages total={62} start={3} />
          <div className={styles.phone}>
            <Pages start={4} />
          </div>
        </div>
      </Specimen>
    </>
  );
}

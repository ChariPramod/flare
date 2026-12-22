'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import {
  ArchiveRestore,
  Ellipsis,
  LayoutGrid,
  List,
  Mail,
  Plus,
  Trash2,
  Waypoints,
} from 'lucide-react';
import { useApi } from '../lib/api';
import { shortMoment } from './campaign-model';
import { authorName } from './content-author';
import { CursorPages, Failure, NothingFound } from './content-parts';
import { Badge, StatusPill } from './ds/badge';
import { Button, IconButton } from './ds/button';
import {
  DataTable,
  RowActions,
  TableNumber,
  TableTitle,
  type TableColumn,
  type TableSort,
} from './ds/data-table';
import { useDelayed } from './ds/delayed';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { FilterChip, FilterChips } from './ds/filter-chip';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from './ds/menu';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Segment, Segmented } from './ds/segmented';
import { Skeleton } from './ds/skeleton';
import { TableSearch, TableToolbar } from './ds/table-toolbar';
import { EmailThumb } from './email-builder/email-thumb';
import { fillFields } from './email-builder/render';
import { useTyped, writeAddress, type CursorPage } from './sending-list';
import { ProblemBanner } from './sending-parts';
import { CreateTemplate } from './template-create';
import styles from './template-list.module.css';
import type { TemplateRow } from './template-model';
import { DeleteTemplate, TemplateUsage, useBringBack } from './template-usage';

const shows = [
  { value: '', label: 'All' },
  { value: 'published', label: 'Published' },
  { value: 'draft', label: 'Drafts' },
  { value: 'deleted', label: 'Deleted' },
];
const sorts: Record<string, TableSort> = {
  name: { column: 'name', direction: 'ascending' },
  '-name': { column: 'name', direction: 'descending' },
  updated: { column: 'updated_at', direction: 'ascending' },
  '-updated': { column: 'updated_at', direction: 'descending' },
};
const usualSort = '-updated';
const sortName = ({ column, direction }: TableSort) =>
  `${direction === 'descending' ? '-' : ''}${column === 'name' ? 'name' : 'updated'}`;
const sampleValues = { first_name: 'Alex', last_name: 'Morgan', email: 'alex@example.test' };
const detailOf = (row: TemplateRow) => row.alias ?? row.subject ?? 'No identifier';
const picture = (html: string) =>
  fillFields(html.replace(/\{%[^%]*%\}/g, ''), sampleValues, true).replace(/\{\{[^}]*\}\}/g, '');

type Asked = { row: TemplateRow; what: 'usage' | 'delete' };

function TemplateMenu({
  row,
  writable,
  ask,
}: {
  row: TemplateRow;
  writable: boolean;
  ask: (what: Asked['what']) => void;
}) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <IconButton label={`More for ${row.name}`} size="xs">
          <Ellipsis size={16} aria-hidden="true" />
        </IconButton>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuItem icon={<Waypoints />} onSelect={() => ask('usage')}>
          Where it is used
        </MenuItem>
        {writable && (
          <>
            <MenuSeparator />
            <MenuItem icon={<Trash2 />} tone="danger" onSelect={() => ask('delete')}>
              Delete
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

function TemplateCard({ row }: { row: TemplateRow }) {
  return (
    <Link href={`/templates/${row.id}`} className={styles.card}>
      <span className={styles.thumb}>
        {row.html ? (
          <EmailThumb title="" html={picture(row.html)} />
        ) : (
          <Mail size={24} aria-hidden="true" />
        )}
      </span>
      <span className={styles.words}>
        <span className={styles.name} title={row.name}>
          {row.name}
        </span>
        <span className={styles.detail}>
          <span>{detailOf(row)}</span>
          {row.status === 'draft' ? (
            <Badge>Draft</Badge>
          ) : (
            <span className={styles.version}>v{row.versions}</span>
          )}
        </span>
      </span>
    </Link>
  );
}

const Moment = ({ value }: { value: string }) => (
  <time dateTime={value} className={styles.date}>
    {shortMoment(value)}
  </time>
);

const nameColumn: TableColumn<TemplateRow> = {
  id: 'name',
  header: 'Template',
  sortable: true,
  cell: (row) => (
    <TableTitle title={<span title={row.name}>{row.name}</span>} detail={detailOf(row)} />
  ),
};
const versionColumn: TableColumn<TemplateRow> = {
  id: 'version',
  header: 'Versions',
  kind: 'number',
  width: 104,
  cell: (row) => <TableNumber value={row.versions} />,
};
const columns: TableColumn<TemplateRow>[] = [
  nameColumn,
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 124,
    cell: (row) => (
      <StatusPill tone={row.status === 'draft' ? 'neutral' : 'sage'}>
        {row.status === 'draft' ? 'Draft' : 'Published'}
      </StatusPill>
    ),
  },
  versionColumn,
  {
    id: 'updated_at',
    header: 'Last saved',
    width: 148,
    sortable: true,
    firstSort: 'descending',
    cell: (row) => <Moment value={row.updated_at} />,
  },
  {
    id: 'author',
    header: 'Saved by',
    width: 160,
    cell: (row) => authorName(row.saved_by) ?? <TableNumber value={null} />,
  },
];

export function TemplateList({ writable, editable }: { writable: boolean; editable: boolean }) {
  const params = useSearchParams();
  const read = (name: string) => params.get(name) ?? '';
  const [creating, setCreating] = useState(false);
  const [asked, setAsked] = useState<Asked>();
  const [open, setOpen] = useState(false);
  const [returning, setReturning] = useState('');
  const bringBack = useBringBack();
  const show = shows.some(({ value }) => value === read('show')) ? read('show') : '';
  const deleted = show === 'deleted';
  const view = read('view') === 'list' ? 'list' : 'gallery';
  const gallery = view === 'gallery' && !deleted;
  const sortKey = read('sort') in sorts ? read('sort') : usualSort;
  const sort = sorts[gallery ? usualSort : sortKey]!;
  const after = read('after');
  const search = read('q');
  const query = useApi<CursorPage<TemplateRow>>(
    `platform/templates?${new URLSearchParams({
      limit: gallery ? '20' : '25',
      sort: sort.column,
      order: sort.direction === 'ascending' ? 'asc' : 'desc',
      ...(gallery && { include: 'html' }),
      ...(search && { search }),
      ...(deleted ? { archived: 'true' } : show && { status: show }),
      ...(after && { after }),
    })}`,
    undefined,
    true,
  );
  const [text, type] = useTyped(search, (q) => writeAddress('', { q, after: '' }));
  const waiting = useDelayed(query.isPending);
  const rows = query.data?.data ?? [];
  const narrowed = Boolean(search || show);
  const ask = (row: TemplateRow) => (what: Asked['what']) => {
    setAsked({ row, what });
    setOpen(true);
  };
  const create = {
    label: 'Create template',
    icon: <Plus size={16} aria-hidden="true" />,
    onSelect: () => setCreating(true),
  };
  const retry = () => void query.refetch();
  const nothing = query.error ? (
    <Failure error={query.error} what="Your templates" onRetry={retry} />
  ) : search ? (
    <NothingFound text={search} onClear={() => writeAddress('', { q: '', after: '' })} />
  ) : (
    <EmptyState
      kind="no-results"
      title={
        deleted
          ? 'No deleted templates'
          : show === 'draft'
            ? 'Every template is published'
            : 'Nothing is published yet'
      }
      action={
        <Button variant="outline" onClick={() => writeAddress('', { show: '', after: '' })}>
          Show all templates
        </Button>
      }
    >
      {deleted
        ? 'A template you delete waits here, and you can bring it back.'
        : show === 'draft'
          ? 'A template stays a draft until you publish it for the first time.'
          : 'Open a draft and publish it to use it in a campaign.'}
    </EmptyState>
  );
  const pages = (
    <CursorPages
      noun="templates"
      after={after}
      last={rows.at(-1)?.id}
      hasMore={Boolean(query.data?.has_more) && !query.isPlaceholderData}
      onTurn={(next) => writeAddress('', { after: next }, 'push')}
    />
  );
  const paged = Boolean(after || query.data?.has_more);
  const tableColumns: TableColumn<TemplateRow>[] = deleted
    ? [
        { ...nameColumn, sortable: false },
        versionColumn,
        {
          id: 'updated_at',
          header: 'Deleted',
          width: 148,
          cell: (row) => <Moment value={row.updated_at} />,
        },
        ...(writable
          ? [
              {
                id: 'back',
                header: 'Bring back',
                kind: 'actions' as const,
                width: 148,
                cell: (row: TemplateRow) => (
                  <Button
                    size="sm"
                    variant="outline"
                    leading={<ArchiveRestore size={16} aria-hidden="true" />}
                    aria-label={`Bring back ${row.name}`}
                    loading={returning === row.id}
                    onClick={() => {
                      setReturning(row.id);
                      void bringBack(row).finally(() => setReturning(''));
                    }}
                  >
                    Bring back
                  </Button>
                ),
              },
            ]
          : []),
      ]
    : [
        ...columns,
        {
          id: 'actions',
          header: 'Actions',
          kind: 'actions',
          width: 56,
          cell: (row) => (
            <RowActions>
              <TemplateMenu row={row} writable={writable} ask={ask(row)} />
            </RowActions>
          ),
        },
      ];
  return (
    <PageBody>
      <PageHeader
        title="Templates"
        description="Reusable emails you design once and send again. Every version you publish is kept."
        primary={writable ? create : undefined}
      />
      {query.error && rows.length > 0 && (
        <ProblemBanner
          title="The list could not be refreshed"
          error={query.error}
          onRetry={retry}
        />
      )}
      {query.data && !query.isPlaceholderData && !rows.length && !narrowed && !after ? (
        <EmptyState
          className={styles.first}
          headingLevel={2}
          picture={<EmptyPicture name="campaigns" />}
          title="Design your first template"
          action={
            writable && (
              <Button variant="primary" leading={create.icon} onClick={create.onSelect}>
                {editable ? 'Design a template' : 'Create a template'}
              </Button>
            )
          }
          secondary={
            <Button
              variant="ghost"
              onClick={() => writeAddress('', { show: 'deleted', after: '' }, 'push')}
            >
              See deleted templates
            </Button>
          }
        >
          {editable
            ? 'Start from a ready design, make it yours, then use it in every campaign.'
            : writable
              ? 'Write one in HTML here, or design it in Development and publish it to Production.'
              : 'Templates show up here as soon as someone on your team makes one.'}
        </EmptyState>
      ) : (
        <div className={styles.list} data-tour="templates-list">
          <TableToolbar
            search={
              <TableSearch
                label="Search templates"
                value={text}
                loading={query.isFetching && query.isPlaceholderData}
                onValueChange={type}
              />
            }
            view={
              !deleted && (
                <Segmented
                  label="Show templates as"
                  value={view}
                  onValueChange={(next) =>
                    writeAddress('', { view: next === 'list' ? next : '', after: '' })
                  }
                >
                  <Segment
                    value="gallery"
                    label="Gallery"
                    icon={<LayoutGrid size={16} aria-hidden="true" />}
                  />
                  <Segment value="list" label="List" icon={<List size={16} aria-hidden="true" />} />
                </Segmented>
              )
            }
          >
            <FilterChips label="Show">
              {shows.map(({ value, label }) => (
                <FilterChip
                  key={label}
                  selected={show === value}
                  onSelectedChange={() => writeAddress('', { show: value, after: '' })}
                >
                  {label}
                </FilterChip>
              ))}
            </FilterChips>
          </TableToolbar>
          {!gallery ? (
            <DataTable
              label={deleted ? 'Deleted templates' : 'Templates'}
              noun="templates"
              lines={2}
              loading={query.isPending}
              refreshing={query.isPlaceholderData}
              columns={tableColumns}
              rows={rows}
              rowId={(row) => row.id}
              rowName={(row) => row.name}
              rowHref={deleted ? undefined : (row) => `/templates/${row.id}`}
              sort={deleted ? undefined : sort}
              onSortChange={(next) => {
                const name = sortName(next);
                writeAddress('', { sort: name === usualSort ? '' : name, after: '' });
              }}
              empty={nothing}
              footer={paged && pages}
            />
          ) : rows.length ? (
            <>
              <ul className={styles.gallery} aria-label="Templates" aria-busy={query.isFetching}>
                {rows.map((row) => (
                  <li key={row.id}>
                    <TemplateCard row={row} />
                    <span className={styles.menu}>
                      <TemplateMenu row={row} writable={writable} ask={ask(row)} />
                    </span>
                  </li>
                ))}
              </ul>
              {pages}
            </>
          ) : query.isPending ? (
            <div className={styles.gallery} role="status" aria-label="Loading templates">
              {waiting &&
                Array.from({ length: 8 }, (_, index) => (
                  <Skeleton key={index} width="100%" height={248} />
                ))}
            </div>
          ) : (
            <div className={styles.first}>{nothing}</div>
          )}
        </div>
      )}
      {creating && <CreateTemplate visual={editable} onClose={() => setCreating(false)} />}
      {asked && (
        <>
          <TemplateUsage
            template={asked.row}
            open={open && asked.what === 'usage'}
            onClose={() => setOpen(false)}
          />
          <DeleteTemplate
            template={asked.row}
            open={open && asked.what === 'delete'}
            onClose={() => setOpen(false)}
          />
        </>
      )}
    </PageBody>
  );
}

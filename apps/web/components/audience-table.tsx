'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import { Ellipsis, Pencil, Send, Trash2, Users, Waypoints } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { messageOf, RetryBanner } from './audience-parts';
import { Button, IconButton } from './ds/button';
import { DataTable, RowActions, type TableColumn, type TableSort } from './ds/data-table';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ds/menu';
import { sortRows, type SortValue } from './ds/table-logic';
import { TableSearch, TableToolbar } from './ds/table-toolbar';

type NamedRow = { id: string; name: string };
export type AudienceColumn<Row> = TableColumn<Row> & { sortValue?: (row: Row) => SortValue };

export function AudienceTable<Row extends NamedRow>({
  label,
  noun,
  query,
  columns,
  lines = 1,
  searchText = ({ name }) => name,
  rowHref,
  onRowOpen,
  empty,
}: {
  label: string;
  noun: string;
  query: UseQueryResult<Row[]>;
  columns: AudienceColumn<Row>[];
  lines?: 1 | 2;
  searchText?: (row: Row) => string;
  rowHref?: (row: Row) => string;
  onRowOpen?: (row: Row) => void;
  empty: { title: string; text: string; action?: ReactNode };
}) {
  const params = useSearchParams();
  const [search, setSearch] = useState(() => params.get('q') ?? '');
  const [sort, setSort] = useState<TableSort>({ column: 'name', direction: 'ascending' });
  useEffect(() => {
    const text = search ? `?${new URLSearchParams({ q: search })}` : '';
    if (location.search !== text) history.replaceState(null, '', `${location.pathname}${text}`);
  }, [search]);
  const all = query.data ?? [];
  const words = search.trim().toLowerCase();
  const found = all.filter((row) => searchText(row).toLowerCase().includes(words));
  const by = columns.find(({ id }) => id === sort.column)?.sortValue ?? (({ name }: Row) => name);
  const rows = sortRows(found, sort.direction, by);
  if (query.isSuccess && !all.length)
    return (
      <EmptyState
        picture={<EmptyPicture name="contacts" />}
        title={empty.title}
        headingLevel={2}
        action={empty.action}
      >
        {empty.text}
      </EmptyState>
    );
  return (
    <>
      {query.isError && all.length > 0 && (
        <RetryBanner error={query.error} retry={() => void query.refetch()}>
          These {noun} may be out of date
        </RetryBanner>
      )}
      <DataTable
        label={label}
        noun={noun}
        columns={columns.map((column) => ({ ...column, sortable: Boolean(column.sortValue) }))}
        rows={rows}
        rowId={({ id }) => id}
        rowName={({ name }) => name}
        rowHref={rowHref}
        onRowOpen={onRowOpen}
        lines={lines}
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        skeletonRows={4}
        sort={sort}
        onSortChange={setSort}
        toolbar={
          <TableToolbar
            search={
              <TableSearch label={`Search ${noun}`} value={search} onValueChange={setSearch} />
            }
          />
        }
        empty={
          query.isError ? (
            <EmptyState
              kind="failure"
              title={`Your ${noun} did not load`}
              action={
                <Button variant="outline" onClick={() => void query.refetch()}>
                  Try again
                </Button>
              }
            >
              {messageOf(query.error)}
            </EmptyState>
          ) : (
            <EmptyState
              kind="no-results"
              title={`No ${noun} match “${search.trim()}”`}
              action={
                <Button variant="outline" onClick={() => setSearch('')}>
                  Clear search and show all
                </Button>
              }
            />
          )
        }
      />
    </>
  );
}

export function EditMenu({
  name,
  editLabel = 'Edit',
  peopleHref,
  sendHref,
  onUsage,
  onEdit,
  onDelete,
}: {
  name: string;
  editLabel?: string;
  peopleHref?: string;
  sendHref?: string;
  onUsage?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const router = useRouter();
  return (
    <RowActions>
      <Menu>
        <MenuTrigger asChild>
          <IconButton label={`Actions for ${name}`} size="sm">
            <Ellipsis aria-hidden="true" />
          </IconButton>
        </MenuTrigger>
        <MenuContent align="end">
          {peopleHref && (
            <MenuItem icon={<Users size={16} />} onSelect={() => router.push(peopleHref)}>
              See the people
            </MenuItem>
          )}
          {onUsage && (
            <MenuItem icon={<Waypoints size={16} />} onSelect={onUsage}>
              Where it is used
            </MenuItem>
          )}
          {sendHref && (
            <MenuItem icon={<Send size={16} />} onSelect={() => router.push(sendHref)}>
              Create campaign
            </MenuItem>
          )}
          {onEdit && (
            <MenuItem icon={<Pencil size={16} />} onSelect={onEdit}>
              {editLabel}
            </MenuItem>
          )}
          {onDelete && (
            <MenuItem icon={<Trash2 size={16} />} tone="danger" onSelect={onDelete}>
              Delete
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
    </RowActions>
  );
}

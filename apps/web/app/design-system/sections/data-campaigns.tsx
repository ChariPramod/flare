'use client';

import { Archive, Copy, Download, MoreHorizontal, Pencil, Plus, Tag, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { BulkAction } from '../../../components/ds/bulk-bar';
import { Button, IconButton } from '../../../components/ds/button';
import {
  DataTable,
  RowActions,
  type TableDensity,
  type TableSelection,
  type TableSort,
} from '../../../components/ds/data-table';
import { EmptyState } from '../../../components/ds/empty-state';
import { Filters, type Filter } from '../../../components/ds/filters';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from '../../../components/ds/menu';
import { Pagination } from '../../../components/ds/pagination';
import { selectedCount, sortRows } from '../../../components/ds/table-logic';
import { TableSearch, TableToolbar, ViewMenu } from '../../../components/ds/table-toolbar';
import { campaignColumns, campaignFields, campaigns, passes, type Campaign } from './data-sample';

export function CampaignActions({ name }: { name: string }) {
  return (
    <RowActions
      quick={
        <IconButton label={`Edit ${name}`} size="xs">
          <Pencil size={16} aria-hidden="true" />
        </IconButton>
      }
    >
      <Menu>
        <MenuTrigger asChild>
          <IconButton label={`More for ${name}`} size="xs">
            <MoreHorizontal size={16} aria-hidden="true" />
          </IconButton>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem icon={<Pencil />}>Edit</MenuItem>
          <MenuItem icon={<Copy />}>Make a copy</MenuItem>
          <MenuItem icon={<Archive />}>Archive</MenuItem>
          <MenuSeparator />
          <MenuItem icon={<Trash2 />} tone="danger">
            Delete
          </MenuItem>
        </MenuContent>
      </Menu>
    </RowActions>
  );
}

export const bulkActions = (
  <>
    <BulkAction icon={<Tag aria-hidden="true" />}>Add tag</BulkAction>
    <BulkAction icon={<Download aria-hidden="true" />}>Export</BulkAction>
    <BulkAction icon={<Trash2 aria-hidden="true" />}>Delete</BulkAction>
  </>
);

const startFilters: Filter[] = [
  { id: 'status-1', field: 'status', operator: 'is', values: ['sent', 'scheduled'] },
  { id: 'opened-1', field: 'opened', operator: 'over', values: ['40'] },
];

export function CampaignsList() {
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState(startFilters);
  const [sort, setSort] = useState<TableSort>({ column: 'day', direction: 'descending' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [density, setDensity] = useState<TableDensity>('comfortable');
  const [hidden, setHidden] = useState<string[]>([]);
  const [selection, setSelection] = useState<TableSelection>({
    ids: new Set(['known-2', 'known-4', 'past-3']),
  });
  const words = search.trim().toLowerCase();
  const found = campaigns.filter(
    (row) =>
      row.name.toLowerCase().includes(words) && filters.every((filter) => passes(row, filter)),
  );
  const read = campaignColumns.find(({ id }) => id === sort.column)!.value!;
  const rows = sortRows(found, sort.direction, read).slice((page - 1) * pageSize, page * pageSize);
  const narrow = (change: () => void) => {
    change();
    setPage(1);
    setSelection({ ids: new Set() });
  };
  return (
    <DataTable
      label="Campaigns"
      noun="campaigns"
      lines={2}
      density={density}
      columns={[
        ...campaignColumns.filter(({ id }) => !hidden.includes(id)),
        {
          id: 'actions',
          header: 'Actions',
          kind: 'actions',
          cell: (row) => <CampaignActions name={row.name} />,
        },
      ]}
      rows={rows}
      rowId={(row) => row.id}
      rowName={(row) => row.name}
      rowHref={(row) => `#${row.id}`}
      total={found.length}
      sort={sort}
      onSortChange={(next) => {
        setSort(next);
        setPage(1);
      }}
      selection={selection}
      onSelectionChange={setSelection}
      bulkActions={bulkActions}
      toolbar={
        <TableToolbar
          search={
            <TableSearch
              label="Search campaigns"
              value={search}
              onValueChange={(next) => narrow(() => setSearch(next))}
            />
          }
          view={
            <ViewMenu
              columns={campaignColumns
                .slice(1)
                .map(({ id, header }) => ({ id, label: header, shown: !hidden.includes(id) }))}
              onColumnChange={(id, shown) =>
                setHidden(shown ? hidden.filter((item) => item !== id) : [...hidden, id])
              }
              density={density}
              onDensityChange={setDensity}
            />
          }
          action={
            <Button
              variant="primary"
              size="sm"
              aria-label="New campaign"
              leading={<Plus size={16} aria-hidden="true" />}
            >
              New campaign
            </Button>
          }
        >
          <Filters
            fields={campaignFields}
            value={filters}
            onValueChange={(next) => narrow(() => setFilters(next))}
          />
        </TableToolbar>
      }
      footer={
        <Pagination
          page={page}
          total={found.length}
          pageSize={pageSize}
          pageSizes={[10, 25, 50]}
          selected={selectedCount(selection, found.length)}
          onPageChange={setPage}
          onPageSizeChange={(next) => {
            setPageSize(next);
            setPage(1);
          }}
        />
      }
      empty={
        <EmptyState
          kind="no-results"
          title={words ? `Nothing matches “${search.trim()}”` : undefined}
          action={
            <Button
              variant="outline"
              onClick={() =>
                narrow(() => {
                  setSearch('');
                  setFilters([]);
                })
              }
            >
              Show every campaign
            </Button>
          }
        >
          Check the spelling, or take a filter away.
        </EmptyState>
      }
    />
  );
}

export type { Campaign };

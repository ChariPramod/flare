'use client';
import { Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { isMissing, useApi } from '../../lib/api';
import { connectedFilter } from '../../lib/connections';
import { ConnectedFilters } from '../connected-filters';
import { Badge } from '../ds/badge';
import { Button, IconButton } from '../ds/button';
import { DataTable, TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ds/menu';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { TableToolbar } from '../ds/table-toolbar';
import { writeAddress } from '../sending-list';
import { EngineMissing, message, ProblemBanner, Quiet, ReadOnly, When } from '../sending-parts';
import type { InboxRow, Listed } from './data';
import { CreateInbox, DeleteInbox, EditInbox } from './inbox-dialogs';
import styles from './inbox-list.module.css';
import { plural } from './words';

const byNeed = (one: InboxRow, other: InboxRow) =>
  Number(other.unread > 0) - Number(one.unread > 0) || one.name.localeCompare(other.name);

const columns: TableColumn<InboxRow>[] = [
  {
    id: 'name',
    header: 'Inbox',
    cell: (row) => <TableTitle title={row.name} detail={row.email_address} />,
  },
  {
    id: 'unread',
    header: 'Unread',
    width: 150,
    cell: (row) =>
      row.unread ? (
        <Badge tone="blue" dot>
          {row.unread.toLocaleString()} unread
        </Badge>
      ) : (
        <span className={styles.calm}>All read</span>
      ),
  },
  {
    id: 'last',
    header: 'Last mail',
    width: 160,
    cell: (row) =>
      row.last_received ? (
        <When at={row.last_received} />
      ) : (
        <span className={styles.calm}>None yet</span>
      ),
  },
];

export function InboxList({ writable }: { writable: boolean }) {
  const query = useApi<Listed<InboxRow> & { unread_total: number }>(
    'platform/inboxes?limit=100&include=unread_total',
    5000,
  );
  const [creating, setCreating] = useState(false);
  const [chosen, setChosen] = useState<{ row: InboxRow; action: 'edit' | 'delete' } | null>(null);
  const links = connectedFilter(useSearchParams(), ['domain_id']);
  const domains = useApi<{ id: string; name: string }[]>('domains').data;
  const domain = domains?.find(({ id }) => id === links.domain_id)?.name;
  const rows = query.data?.data
    .filter((row) => !domain || row.email_address.endsWith(`@${domain}`))
    .sort(byNeed);
  const unread = query.data?.unread_total ?? 0;
  const close = (open: boolean) => !open && setChosen(null);
  const actions: TableColumn<InboxRow> = {
    id: 'actions',
    header: 'Actions',
    kind: 'actions',
    cell: (row) => (
      <Menu>
        <MenuTrigger asChild>
          <IconButton label={`Actions for ${row.name}`} size="sm">
            <Ellipsis aria-hidden="true" />
          </IconButton>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem icon={<Pencil size={16} />} onSelect={() => setChosen({ row, action: 'edit' })}>
            Rename
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            tone="danger"
            icon={<Trash2 size={16} />}
            onSelect={() => setChosen({ row, action: 'delete' })}
          >
            Delete inbox
          </MenuItem>
        </MenuContent>
      </Menu>
    ),
  };
  const create = {
    label: 'New inbox',
    icon: <Plus size={16} aria-hidden="true" />,
    onSelect: () => setCreating(true),
  };
  return (
    <PageBody>
      <PageHeader
        title="Inboxes"
        description={
          rows?.length
            ? unread
              ? `${plural(unread, 'conversation')} to read.`
              : 'Everything is read.'
            : 'Shared addresses your team answers from, such as support@ or hello@.'
        }
        primary={writable && query.data?.data.length ? create : undefined}
        data-tour="inboxes-head"
      />
      {!writable && (
        <ReadOnly>
          You can read the inboxes. Answering, sorting and changing them needs the editor, admin or
          owner role.
        </ReadOnly>
      )}
      {isMissing(query.error) ? (
        <EngineMissing />
      ) : (
        <>
          {rows && (
            <ProblemBanner
              title="Refresh failed, showing the last loaded inboxes"
              error={query.error}
              busy={query.isFetching}
              onRetry={() => void query.refetch()}
            />
          )}
          <div data-tour="inboxes-table">
            <DataTable
              toolbar={
                links.domain_id && (
                  <TableToolbar>
                    <ConnectedFilters
                      filter={links}
                      onRemove={(key) => writeAddress('', { [key]: '' })}
                    />
                  </TableToolbar>
                )
              }
              label="Inboxes"
              noun="inboxes"
              columns={writable ? [...columns, actions] : columns}
              rows={rows ?? []}
              rowId={(row) => row.id}
              rowName={(row) => row.name}
              rowHref={(row) => `/inboxes/${row.id}`}
              total={rows?.length ?? 0}
              loading={query.isPending}
              empty={
                query.error ? (
                  <EmptyState
                    kind="failure"
                    picture={<EmptyPicture name="events" />}
                    title="The inboxes could not be loaded"
                    action={
                      <Button
                        size="sm"
                        variant="outline"
                        loading={query.isFetching}
                        onClick={() => void query.refetch()}
                      >
                        Retry
                      </Button>
                    }
                  >
                    {message(query.error)}
                  </EmptyState>
                ) : domain && query.data?.data.length ? (
                  <EmptyState
                    kind="no-results"
                    picture={<EmptyPicture name="search" />}
                    title={`No inbox at ${domain}`}
                    action={
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => writeAddress('', { domain_id: '' })}
                      >
                        Show every inbox
                      </Button>
                    }
                  >
                    The inboxes you have are on another domain.
                  </EmptyState>
                ) : (
                  <EmptyState
                    picture={<EmptyPicture name="campaigns" />}
                    title="No inbox yet"
                    action={
                      writable && (
                        <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
                          Create an inbox
                        </Button>
                      )
                    }
                  >
                    An inbox collects the mail to one shared address, so your whole team can read it
                    and answer from Flare. It needs a verified domain that receives mail.
                  </EmptyState>
                )
              }
            />
          </div>
          {query.data?.has_more && <Quiet>The first 100 inboxes are shown.</Quiet>}
        </>
      )}
      <CreateInbox open={creating} onOpenChange={setCreating} />
      {chosen && (
        <>
          <EditInbox open={chosen.action === 'edit'} onOpenChange={close} inbox={chosen.row} />
          <DeleteInbox open={chosen.action === 'delete'} onOpenChange={close} inbox={chosen.row} />
        </>
      )}
    </PageBody>
  );
}

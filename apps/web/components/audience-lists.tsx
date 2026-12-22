'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';
import { api, date, useApi } from '../lib/api';
import { hrefOf } from '../lib/connections';
import { AudienceHeader, day, FormDialog, useAudienceReload, useOpen } from './audience-parts';
import { AudienceTable, EditMenu, type AudienceColumn } from './audience-table';
import { AudienceUsage, UsedBeforeDelete } from './audience-usage';
import type { ContactList } from './contact-import';
import { Button } from './ds/button';
import { TableNumber } from './ds/data-table';
import { ConfirmDialog } from './ds/dialog';
import { Field, Input } from './ds/text-field';
import { toast } from './ds/toast';

type List = ContactList & { created_at: string };

export function Lists({ writable }: { writable: boolean }) {
  const query = useApi<List[]>('contact-lists');
  const reload = useAudienceReload();
  const editing = useOpen<List | null>(null);
  const removing = useOpen<List | null>(null);
  const using = useOpen<List | null>(null);
  const [nameError, setNameError] = useState('');
  const list = editing.item;
  const create = () => editing.show(null);
  const columns: AudienceColumn<List>[] = [
    { id: 'name', header: 'List', sortValue: ({ name }) => name, cell: ({ name }) => name },
    {
      id: 'people',
      header: 'People',
      kind: 'number',
      width: 120,
      sortValue: ({ contact_count }) => contact_count,
      cell: ({ contact_count }) => <TableNumber value={contact_count} />,
    },
    {
      id: 'created',
      header: 'Created',
      kind: 'number',
      width: 140,
      sortValue: ({ created_at }) => created_at,
      cell: ({ created_at }) => (
        <time dateTime={created_at} title={date(created_at)}>
          {day(created_at)}
        </time>
      ),
    },
    {
      id: 'actions',
      header: 'Actions',
      kind: 'actions',
      width: 64,
      cell: (row) => (
        <EditMenu
          name={row.name}
          editLabel="Rename"
          peopleHref={hrefOf('list', row)}
          onUsage={() => using.show(row)}
          sendHref={
            writable ? `/broadcasts?create=1&list_id=${encodeURIComponent(row.id)}` : undefined
          }
          onEdit={writable ? () => editing.show(row) : undefined}
          onDelete={writable ? () => removing.show(row) : undefined}
        />
      ),
    },
  ];
  return (
    <>
      <AudienceHeader
        section="lists"
        description="A list holds the people you put in it: an import, or contacts you pick by hand."
        primary={
          writable
            ? { label: 'Create list', icon: <Plus size={16} />, onSelect: create }
            : undefined
        }
      />
      <AudienceTable
        label="Lists"
        noun="lists"
        query={query}
        columns={columns}
        rowHref={(row) => hrefOf('list', row)}
        empty={{
          title: writable ? 'Make your first list' : 'No lists yet',
          text: writable
            ? 'Name it here, then add people from the Contacts tab or import a file into it.'
            : 'Someone who can edit this workspace has to create one first.',
          action: writable && (
            <Button variant="primary" leading={<Plus aria-hidden="true" />} onClick={create}>
              Create your first list
            </Button>
          ),
        }}
      />
      <FormDialog
        open={editing.open}
        onClose={() => {
          setNameError('');
          editing.hide();
        }}
        title={list ? 'Rename list' : 'Create a list'}
        description={
          list
            ? 'Campaigns that use this list keep using it.'
            : 'Then add people to it from the Contacts tab, or import a file into it.'
        }
        submitLabel="Save list"
        submit={(form) => {
          const name = String(form.get('name')).trim();
          setNameError(name ? '' : 'Give the list a name.');
          if (!name) return;
          return api(list ? `contact-lists/${list.id}` : 'contact-lists', list ? 'PATCH' : 'POST', {
            name,
          }).then(() => {
            toast.success(list ? 'List renamed' : 'List created');
            void reload();
          });
        }}
      >
        <Field label="List name" error={nameError}>
          <Input name="name" maxLength={120} autoComplete="off" defaultValue={list?.name} />
        </Field>
      </FormDialog>
      <AudienceUsage kind="list" item={using.item} open={using.open} onClose={using.hide} />
      <ConfirmDialog
        open={removing.open}
        onOpenChange={(open) => !open && removing.hide()}
        title={`Delete “${removing.item?.name}”?`}
        description={
          <>
            Only the list goes away. Its contacts stay in your audience, and past campaigns keep
            their results.
            {removing.item && <UsedBeforeDelete kind="list" id={removing.item.id} />}
          </>
        }
        confirmLabel="Delete list"
        onConfirm={async () => {
          await api(`contact-lists/${removing.item!.id}`, 'DELETE');
          toast.success('List deleted');
          await reload();
        }}
      />
    </>
  );
}

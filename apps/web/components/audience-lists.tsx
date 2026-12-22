'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';
import { api, date, useApi } from '../lib/api';
import { AudienceHeader, day, FormDialog, useAudienceReload, useOpen } from './audience-parts';
import { AudienceTable, EditMenu, type AudienceColumn } from './audience-table';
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
    ...(writable
      ? [
          {
            id: 'actions',
            header: 'Actions',
            kind: 'actions' as const,
            width: 64,
            cell: (row: List) => (
              <EditMenu
                name={row.name}
                editLabel="Rename"
                onEdit={() => editing.show(row)}
                onDelete={() => removing.show(row)}
              />
            ),
          },
        ]
      : []),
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
        rowHref={({ id }) => `/audience/contacts?list_id=${id}`}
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
      <ConfirmDialog
        open={removing.open}
        onOpenChange={(open) => !open && removing.hide()}
        title={`Delete “${removing.item?.name}”?`}
        description="Only the list goes away. Its contacts stay in your audience, and past campaigns keep their results."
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

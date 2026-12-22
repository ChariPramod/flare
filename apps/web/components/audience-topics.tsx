'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';
import { api, useApi } from '../lib/api';
import { hrefOf } from '../lib/connections';
import { AudienceHeader, FormDialog, useAudienceReload, useOpen } from './audience-parts';
import { AudienceTable, EditMenu, type AudienceColumn } from './audience-table';
import { AudienceUsage, PeopleCount, UsedBeforeDelete } from './audience-usage';
import { StatusPill } from './ds/badge';
import { Button } from './ds/button';
import { Checkbox } from './ds/checkbox';
import { TableTitle } from './ds/data-table';
import { ConfirmDialog } from './ds/dialog';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { toast } from './ds/toast';

type Topic = { id: string; name: string; description: string; default_opt_in: boolean };

export function Topics({ writable }: { writable: boolean }) {
  const query = useApi<Topic[]>('audience-topics');
  const reload = useAudienceReload();
  const editing = useOpen<Topic | null>(null);
  const removing = useOpen<Topic | null>(null);
  const using = useOpen<Topic | null>(null);
  const [nameError, setNameError] = useState('');
  const topic = editing.item;
  const create = () => editing.show(null);
  const columns: AudienceColumn<Topic>[] = [
    {
      id: 'name',
      header: 'Topic',
      sortValue: ({ name }) => name,
      cell: ({ name, description }) => (
        <TableTitle title={name} detail={description || 'No description'} />
      ),
    },
    {
      id: 'default_opt_in',
      header: 'New contacts',
      kind: 'pill',
      width: 180,
      sortValue: ({ default_opt_in }) => Number(default_opt_in),
      cell: ({ default_opt_in }) => (
        <StatusPill tone={default_opt_in ? 'sage' : 'neutral'}>
          {default_opt_in ? 'Receive it' : 'Choose it first'}
        </StatusPill>
      ),
    },
    {
      id: 'people',
      header: 'People',
      kind: 'number',
      width: 104,
      cell: ({ id }) => <PeopleCount filter={{ topic_id: id }} />,
    },
    {
      id: 'actions',
      header: 'Actions',
      kind: 'actions',
      width: 64,
      cell: (row) => (
        <EditMenu
          name={row.name}
          peopleHref={hrefOf('audience-topic', row)}
          onUsage={() => using.show(row)}
          sendHref={
            writable ? `/broadcasts?create=1&topic_id=${encodeURIComponent(row.id)}` : undefined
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
        section="topics"
        description="Topics let people choose what they hear about. They see them on the page your unsubscribe link opens, and can leave one topic without leaving everything."
        primary={
          writable
            ? { label: 'Create topic', icon: <Plus size={16} />, onSelect: create }
            : undefined
        }
      />
      <AudienceTable
        label="Topics"
        noun="topics"
        query={query}
        columns={columns}
        lines={2}
        searchText={({ name, description }) => `${name} ${description}`}
        rowHref={(row) => hrefOf('audience-topic', row)}
        empty={{
          title: writable ? 'Let people choose what they get' : 'No topics yet',
          text: writable
            ? 'Add a topic such as product news. People can then leave one topic and keep the others.'
            : 'Someone who can edit this workspace has to create one first.',
          action: writable && (
            <Button variant="primary" leading={<Plus aria-hidden="true" />} onClick={create}>
              Create your first topic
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
        title={topic ? 'Edit topic' : 'Create a topic'}
        description="Contacts see this name and description when they manage their preferences."
        submitLabel="Save topic"
        submit={(form) => {
          const name = String(form.get('name')).trim();
          setNameError(name ? '' : 'Give the topic a name.');
          if (!name) return;
          return api(
            topic ? `audience-topics/${topic.id}` : 'audience-topics',
            topic ? 'PATCH' : 'POST',
            {
              name,
              description: form.get('description'),
              default_opt_in: form.get('default_opt_in') === 'on',
            },
          ).then(() => {
            toast.success(topic ? 'Topic saved' : 'Topic created');
            void reload();
          });
        }}
      >
        <Field label="Topic name" error={nameError}>
          <Input
            name="name"
            maxLength={50}
            autoComplete="off"
            defaultValue={topic?.name}
            placeholder="Product news"
          />
        </Field>
        <Field label="Description" optional>
          <Textarea
            name="description"
            maxLength={200}
            defaultValue={topic?.description}
            placeholder="What is new, once a month."
          />
        </Field>
        <Checkbox
          name="default_opt_in"
          defaultChecked={topic?.default_opt_in ?? true}
          label="Everyone receives this topic until they opt out"
        />
      </FormDialog>
      <AudienceUsage
        kind="audience-topic"
        item={using.item}
        open={using.open}
        onClose={using.hide}
      />
      <ConfirmDialog
        open={removing.open}
        onOpenChange={(open) => !open && removing.hide()}
        title={`Delete “${removing.item?.name}”?`}
        description={
          <>
            People no longer see this topic, and their choice for it is forgotten.
            {removing.item && <UsedBeforeDelete kind="audience-topic" id={removing.item.id} />}
          </>
        }
        confirmLabel="Delete topic"
        onConfirm={async () => {
          await api(`audience-topics/${removing.item!.id}`, 'DELETE');
          toast.success('Topic deleted');
          await reload();
        }}
      />
    </>
  );
}

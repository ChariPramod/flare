'use client';

import { Plus } from 'lucide-react';
import { api, useApi } from '../lib/api';
import { hrefOf } from '../lib/connections';
import { describeSegment, segmentFields, type CustomField } from '../lib/segment-rules';
import { AudienceHeader, useAudienceReload, useOpen } from './audience-parts';
import { AudienceTable, EditMenu, type AudienceColumn } from './audience-table';
import { AudienceUsage, PeopleCount, UsedBeforeDelete } from './audience-usage';
import { Button } from './ds/button';
import { ConfirmDialog } from './ds/dialog';
import { toast } from './ds/toast';
import { SegmentBuilder, type SavedSegment } from './segment-builder';

export function Segments({ writable }: { writable: boolean }) {
  const query = useApi<SavedSegment[]>('audience-segments');
  const custom = useApi<CustomField[]>('contact-properties');
  const reload = useAudienceReload();
  const editing = useOpen<SavedSegment | null>(null);
  const removing = useOpen<SavedSegment | null>(null);
  const using = useOpen<SavedSegment | null>(null);
  const fields = segmentFields(custom.data ?? []);
  const create = () => editing.show(null);
  const columns: AudienceColumn<SavedSegment>[] = [
    { id: 'name', header: 'Segment', sortValue: ({ name }) => name, cell: ({ name }) => name },
    {
      id: 'conditions',
      header: 'Who is in it',
      width: 272,
      cell: ({ definition }) => {
        const words = custom.isPending ? '' : describeSegment(definition, fields);
        return <span title={words}>{words}</span>;
      },
    },
    {
      id: 'people',
      header: 'People',
      kind: 'number',
      width: 104,
      cell: ({ id }) => <PeopleCount filter={{ segment_id: id }} />,
    },
    {
      id: 'actions',
      header: 'Actions',
      kind: 'actions',
      width: 64,
      cell: (row) => (
        <EditMenu
          name={row.name}
          peopleHref={hrefOf('segment', row)}
          onUsage={() => using.show(row)}
          sendHref={
            writable ? `/broadcasts?create=1&segment_id=${encodeURIComponent(row.id)}` : undefined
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
        section="segments"
        description="A segment fills itself with everyone who matches your conditions at the moment a campaign goes out."
        primary={
          writable
            ? { label: 'Create segment', icon: <Plus size={16} />, onSelect: create }
            : undefined
        }
      />
      <AudienceTable
        label="Segments"
        noun="segments"
        query={query}
        columns={columns}
        rowHref={(row) => hrefOf('segment', row)}
        empty={{
          title: writable ? 'Group people by what you know' : 'No segments yet',
          text: writable
            ? 'Pick a few conditions, such as a city or a plan. New people who match join by themselves.'
            : 'Someone who can edit this workspace has to create one first.',
          action: writable && (
            <Button variant="primary" leading={<Plus aria-hidden="true" />} onClick={create}>
              Create your first segment
            </Button>
          ),
        }}
      />
      {editing.open && (
        <SegmentBuilder
          segment={editing.item}
          close={editing.hide}
          saved={() => {
            editing.hide();
            toast.success('Segment saved');
            void reload();
          }}
        />
      )}
      <AudienceUsage kind="segment" item={using.item} open={using.open} onClose={using.hide} />
      <ConfirmDialog
        open={removing.open}
        onOpenChange={(open) => !open && removing.hide()}
        title={`Delete “${removing.item?.name}”?`}
        description={
          <>
            Only the segment goes away. Your contacts stay, and past campaigns keep their results.
            {removing.item && <UsedBeforeDelete kind="segment" id={removing.item.id} />}
          </>
        }
        confirmLabel="Delete segment"
        onConfirm={async () => {
          await api(`audience-segments/${removing.item!.id}`, 'DELETE');
          toast.success('Segment deleted');
          await reload();
        }}
      />
    </>
  );
}

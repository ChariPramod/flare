'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { api, date, useApi } from '../lib/api';
import {
  describeSegment,
  segmentFields,
  type CustomField,
  type SegmentDefinition,
} from '../lib/segment-rules';
import { ContactDetail } from './contact-detail';
import { Contacts } from './contacts-page';
import { customInput, fieldTypes, readCustomValue, type CustomFieldRow } from './custom-fields';
import { SegmentBuilder } from './segment-builder';
import type { ContactList } from './contact-import';
export { BroadcastsPage } from './campaign-pages';
export { TemplatesPage, SafeEmailPreview } from './template-pages';
import { PageHeader, Button, Modal, Field, ErrorBox, DataTable, ConfirmButton } from './ui';

const tabs = [
  ['contacts', 'Contacts'],
  ['lists', 'Lists'],
  ['segments', 'Segments'],
  ['topics', 'Topics'],
  ['properties', 'Custom fields'],
] as const;
export function AudiencePage({ id, writable }: { id?: string; writable: boolean }) {
  const [section, contact] = id?.split('/') ?? ['contacts'];
  return (
    <>
      <PageHeader
        title="Contacts"
        description="The people you write to, and how you group them for campaigns."
      />
      <div className="section-tabs">
        {tabs.map(([key, label]) => (
          <Link
            className={section === key ? 'active' : ''}
            aria-current={section === key ? 'page' : undefined}
            key={key}
            href={`/audience/${key}`}
          >
            {label}
          </Link>
        ))}
      </div>
      {section === 'lists' ? (
        <Lists writable={writable} />
      ) : section === 'segments' ? (
        <Segments writable={writable} />
      ) : section === 'topics' ? (
        <Topics writable={writable} />
      ) : section === 'properties' ? (
        <CustomFields writable={writable} />
      ) : contact ? (
        <ContactDetail id={contact} writable={writable} />
      ) : (
        <Contacts writable={writable} />
      )}
    </>
  );
}

function useSaving(done: () => void) {
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const save = (path: string, method: string, body: unknown) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    void api(path, method, body)
      .then(done, setError)
      .finally(() => setBusy(false));
  };
  return { error, busy, save, reset: () => setError(undefined) };
}

function Lists({ writable }: { writable: boolean }) {
  const query = useApi<(ContactList & { created_at: string })[]>('contact-lists');
  const [editing, setEditing] = useState<ContactList | null>();
  const saving = useSaving(() => {
    setEditing(undefined);
    void query.refetch();
  });
  return (
    <>
      <div className="panel-heading">
        <p className="muted">
          A list holds the people you put in it: an import, or contacts you pick by hand.
        </p>
        <Button className="primary" disabled={!writable} onClick={() => setEditing(null)}>
          <Plus size={15} aria-hidden="true" />
          Create list
        </Button>
      </div>
      <DataTable
        label="Lists"
        searchMode="local"
        searchPlaceholder="Search lists"
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        error={query.error}
        onRetry={() => void query.refetch()}
        onRefresh={() => void query.refetch()}
        data={query.data ?? []}
        columns={[
          {
            accessorKey: 'name',
            header: 'List',
            cell: ({ row }) => (
              <Link className="strong" href={`/audience/contacts?list_id=${row.original.id}`}>
                {row.original.name}
              </Link>
            ),
          },
          { accessorKey: 'contact_count', header: 'Contacts' },
          {
            accessorKey: 'created_at',
            header: 'Created',
            cell: ({ getValue }) => date(getValue()),
          },
          {
            id: 'actions',
            header: 'Actions',
            cell: ({ row }) => (
              <div className="actions">
                <Button
                  className="compact"
                  disabled={!writable}
                  aria-label={`Rename ${row.original.name}`}
                  onClick={() => setEditing(row.original)}
                >
                  Rename
                </Button>
                <ConfirmButton
                  className="compact danger"
                  disabled={!writable}
                  aria-label={`Delete ${row.original.name}`}
                  title={`Delete “${row.original.name}”?`}
                  description="Only the list goes away. Its contacts stay in your audience, and past campaigns keep their results."
                  onConfirm={async () => {
                    await api(`contact-lists/${row.original.id}`, 'DELETE');
                    await query.refetch();
                  }}
                >
                  Delete
                </ConfirmButton>
              </div>
            ),
          },
        ]}
      />
      <Modal
        pending={saving.busy}
        open={editing !== undefined}
        onOpenChange={(open) => {
          if (open) return;
          setEditing(undefined);
          saving.reset();
        }}
        title={editing ? 'Rename list' : 'Create a list'}
        description={
          editing
            ? 'Campaigns that use this list keep using it.'
            : 'Then add people to it from the Contacts tab, or import a file into it.'
        }
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const name = new FormData(event.currentTarget).get('name');
            saving.save(
              editing ? `contact-lists/${editing.id}` : 'contact-lists',
              editing ? 'PATCH' : 'POST',
              { name },
            );
          }}
        >
          <Field label="List name">
            <input name="name" required maxLength={120} defaultValue={editing?.name} />
          </Field>
          <ErrorBox error={saving.error} />
          <div className="dialog-actions">
            <Button className="primary" disabled={saving.busy}>
              Save list
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

type Segment = { id: string; name: string; definition: SegmentDefinition };
function Segments({ writable }: { writable: boolean }) {
  const query = useApi<Segment[]>('audience-segments');
  const custom = useApi<CustomField[]>('contact-properties');
  const [editing, setEditing] = useState<Segment | null>();
  const fields = segmentFields(custom.data ?? []);
  return (
    <>
      <div className="panel-heading">
        <p className="muted">
          A segment fills itself with everyone who matches your conditions at the moment a campaign
          goes out.
        </p>
        <Button className="primary" disabled={!writable} onClick={() => setEditing(null)}>
          <Plus size={15} aria-hidden="true" />
          Create segment
        </Button>
      </div>
      <DataTable
        label="Segments"
        searchMode="local"
        searchPlaceholder="Search segments"
        loading={query.isPending || custom.isPending}
        refreshing={query.isFetching && !query.isPending}
        error={query.error}
        onRetry={() => void query.refetch()}
        onRefresh={() => void query.refetch()}
        data={query.data ?? []}
        columns={[
          {
            accessorKey: 'name',
            header: 'Segment',
            cell: ({ row }) => (
              <Link className="strong" href={`/audience/contacts?segment_id=${row.original.id}`}>
                {row.original.name}
              </Link>
            ),
          },
          {
            id: 'conditions',
            header: 'Who is in it',
            cell: ({ row }) => (
              <span className="muted small">
                {describeSegment(row.original.definition, fields)}
              </span>
            ),
          },
          {
            id: 'actions',
            header: 'Actions',
            cell: ({ row }) => (
              <div className="actions">
                <Button
                  className="compact"
                  disabled={!writable}
                  aria-label={`Edit ${row.original.name}`}
                  onClick={() => setEditing(row.original)}
                >
                  Edit
                </Button>
                <ConfirmButton
                  className="compact danger"
                  disabled={!writable}
                  aria-label={`Delete ${row.original.name}`}
                  title={`Delete “${row.original.name}”?`}
                  description="Only the segment goes away. Your contacts stay, and past campaigns keep their results."
                  onConfirm={async () => {
                    await api(`audience-segments/${row.original.id}`, 'DELETE');
                    await query.refetch();
                  }}
                >
                  Delete
                </ConfirmButton>
              </div>
            ),
          },
        ]}
      />
      {editing !== undefined && (
        <SegmentBuilder
          segment={editing}
          close={() => setEditing(undefined)}
          saved={() => {
            setEditing(undefined);
            void query.refetch();
          }}
        />
      )}
    </>
  );
}

type Topic = { id: string; name: string; description: string; default_opt_in: boolean };
function Topics({ writable }: { writable: boolean }) {
  const query = useApi<Topic[]>('audience-topics');
  const [editing, setEditing] = useState<Topic | null>();
  const saving = useSaving(() => {
    setEditing(undefined);
    void query.refetch();
  });
  return (
    <>
      <div className="panel-heading">
        <p className="muted">
          Topics let people choose what they hear about. They see them on the page your unsubscribe
          link opens, and can leave one topic without leaving everything.
        </p>
        <Button className="primary" disabled={!writable} onClick={() => setEditing(null)}>
          <Plus size={15} aria-hidden="true" />
          Create topic
        </Button>
      </div>
      <DataTable
        label="Topics"
        searchMode="local"
        searchPlaceholder="Search topics"
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        error={query.error}
        onRetry={() => void query.refetch()}
        onRefresh={() => void query.refetch()}
        data={query.data ?? []}
        columns={[
          {
            accessorKey: 'name',
            header: 'Topic',
            cell: ({ row }) => (
              <>
                <strong>{row.original.name}</strong>
                <br />
                <small className="muted">{row.original.description}</small>
              </>
            ),
          },
          {
            accessorKey: 'default_opt_in',
            header: 'New contacts',
            cell: ({ getValue }) => (getValue() ? 'Receive it' : 'Choose it first'),
          },
          {
            id: 'actions',
            header: 'Actions',
            cell: ({ row }) => (
              <div className="actions">
                <Button
                  className="compact"
                  disabled={!writable}
                  aria-label={`Edit ${row.original.name}`}
                  onClick={() => setEditing(row.original)}
                >
                  Edit
                </Button>
                <ConfirmButton
                  className="compact danger"
                  disabled={!writable}
                  aria-label={`Delete ${row.original.name}`}
                  title={`Delete “${row.original.name}”?`}
                  description="People no longer see this topic, and their choice for it is forgotten."
                  onConfirm={async () => {
                    await api(`audience-topics/${row.original.id}`, 'DELETE');
                    await query.refetch();
                  }}
                >
                  Delete
                </ConfirmButton>
              </div>
            ),
          },
        ]}
      />
      <Modal
        pending={saving.busy}
        open={editing !== undefined}
        onOpenChange={(open) => {
          if (open) return;
          setEditing(undefined);
          saving.reset();
        }}
        title={editing ? 'Edit topic' : 'Create a topic'}
        description="Contacts see this name and description when they manage their preferences."
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            saving.save(
              editing ? `audience-topics/${editing.id}` : 'audience-topics',
              editing ? 'PATCH' : 'POST',
              {
                name: form.get('name'),
                description: form.get('description'),
                default_opt_in: form.get('default_opt_in') === 'on',
              },
            );
          }}
        >
          <Field label="Topic name">
            <input
              name="name"
              required
              maxLength={120}
              defaultValue={editing?.name}
              placeholder="Product news"
            />
          </Field>
          <Field label="Description">
            <textarea
              name="description"
              maxLength={1000}
              defaultValue={editing?.description}
              placeholder="What is new, once a month."
            />
          </Field>
          <label className="inline-check">
            <input
              type="checkbox"
              name="default_opt_in"
              defaultChecked={editing?.default_opt_in ?? true}
            />
            Everyone receives this topic until they opt out
          </label>
          <ErrorBox error={saving.error} />
          <div className="dialog-actions">
            <Button className="primary" disabled={saving.busy}>
              Save topic
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

function CustomFields({ writable }: { writable: boolean }) {
  const query = useApi<CustomFieldRow[]>('contact-properties');
  const [editing, setEditing] = useState<CustomFieldRow | null>();
  const [type, setType] = useState<string>('string');
  const [badValue, setBadValue] = useState<unknown>();
  const saving = useSaving(() => {
    setEditing(undefined);
    void query.refetch();
  });
  const open = (row: CustomFieldRow | null) => {
    setType(row?.type ?? 'string');
    setBadValue(undefined);
    setEditing(row);
  };
  return (
    <>
      <div className="panel-heading">
        <p className="muted">
          Extra details you keep about people, such as a city or a plan. Use them in segments and to
          personalize emails.
        </p>
        <Button className="primary" disabled={!writable} onClick={() => open(null)}>
          <Plus size={15} aria-hidden="true" />
          Create field
        </Button>
      </div>
      <DataTable
        label="Custom fields"
        searchMode="local"
        searchPlaceholder="Search fields"
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        error={query.error}
        onRetry={() => void query.refetch()}
        onRefresh={() => void query.refetch()}
        data={query.data ?? []}
        columns={[
          { accessorKey: 'name', header: 'Field' },
          {
            accessorKey: 'type',
            header: 'Kind',
            cell: ({ row }) => fieldTypes[row.original.type] ?? row.original.type,
          },
          {
            id: 'fallback',
            header: 'Used when empty',
            cell: ({ row }) => {
              const { fallback } = row.original;
              return fallback === null || fallback === undefined
                ? '—'
                : typeof fallback === 'boolean'
                  ? fallback
                    ? 'Yes'
                    : 'No'
                  : String(fallback);
            },
          },
          {
            id: 'actions',
            header: 'Actions',
            cell: ({ row }) => (
              <Button
                className="compact"
                disabled={!writable}
                aria-label={`Edit ${row.original.name}`}
                onClick={() => open(row.original)}
              >
                Edit
              </Button>
            ),
          },
        ]}
      />
      <Modal
        pending={saving.busy}
        open={editing !== undefined}
        onOpenChange={(value) => {
          if (value) return;
          setEditing(undefined);
          saving.reset();
        }}
        title={editing ? 'Edit field' : 'Create a field'}
        description="The name and kind of a field cannot change later."
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            try {
              setBadValue(undefined);
              saving.save('contact-properties', 'POST', {
                name: editing?.name ?? form.get('name'),
                type,
                fallback: readCustomValue(type, form.get('fallback')),
              });
            } catch (error) {
              setBadValue(error);
            }
          }}
        >
          <Field
            label="Field name"
            hint="Letters, numbers and underscores, starting with a letter. For example: city"
          >
            <input
              name="name"
              required
              pattern="[a-zA-Z][a-zA-Z0-9_]{0,63}"
              defaultValue={editing?.name}
              disabled={Boolean(editing)}
            />
          </Field>
          <Field label="Kind">
            <select
              value={type}
              disabled={Boolean(editing)}
              onChange={(event) => setType(event.target.value)}
            >
              {Object.entries(fieldTypes).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Use this when a contact has no value"
            hint="Optional. For example “there” makes “Hello there” when the name is missing."
          >
            {customInput('fallback', type, editing?.type === type ? editing.fallback : null)}
          </Field>
          <ErrorBox error={badValue || saving.error} />
          <div className="dialog-actions">
            <Button className="primary" disabled={saving.busy}>
              Save field
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

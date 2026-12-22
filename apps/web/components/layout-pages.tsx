'use client';
import { useState, type FormEvent } from 'react';
import { Eye, Plus } from 'lucide-react';
import { useAction, useApi } from '../lib/api';
import { emailPreview } from '../lib/email-preview';
import { momentText, shortMoment } from './campaign-model';
import { Failure, MissingPage, NothingFound, useRows, WaitingPage } from './content-parts';
import styles from './content-pages.module.css';
import { useEditorDraft } from './drafts';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DataTable, TableNumber, TableTitle, type TableColumn } from './ds/data-table';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody, SectionCard } from './ds/page-layout';
import { Pagination } from './ds/pagination';
import { SaveStatus } from './ds/save-status';
import { Switch } from './ds/switch';
import { TableSearch, TableToolbar } from './ds/table-toolbar';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { PageTrail } from './page-trail';
import { SaveDock, words } from './save-dock';
import { countFieldChanges } from './template-changes';

type Layout = {
  id: string;
  identifier: string;
  name: string;
  current_version: number;
  html: string;
  translations: boolean;
  updated_at?: string;
};
type Version = { version: number; html: string; translations: boolean; created_at?: string };

function CreateLayout({ onClose }: { onClose: () => void }) {
  const create = useAction<Layout>('layouts');
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      await create.mutateAsync({
        identifier: data.get('identifier'),
        name: data.get('name'),
        html: '<main>{{{body}}}</main>',
        translations: false,
      });
      onClose();
    } catch {
      return;
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !create.isPending && onClose()}>
      <DialogContent>
        <DialogHeader
          title="Create layout"
          description="A layout is the frame around your emails: the header, the footer and the colours."
          closeDisabled={create.isPending}
        />
        <form className={styles.form} onSubmit={(event) => void submit(event)}>
          <DialogBody>
            <div className={styles.stack}>
              <Field label="Layout name">
                <Input name="name" required maxLength={120} placeholder="Company wrapper" />
              </Field>
              <Field
                label="Layout identifier"
                help="Small letters, numbers, - and _. It cannot change later."
              >
                <Input
                  mono
                  name="identifier"
                  required
                  pattern="[a-z][a-z0-9_\-]+"
                  spellCheck={false}
                  autoCapitalize="none"
                  placeholder="company-wrapper"
                />
              </Field>
              {create.error && <Banner tone="red">{create.error.message}</Banner>}
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={create.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={create.isPending}>
              Create wrapper
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const columns: TableColumn<Layout>[] = [
  {
    id: 'name',
    header: 'Layout',
    sortable: true,
    cell: (row) => <TableTitle title={<span title={row.name}>{row.name}</span>} />,
  },
  {
    id: 'identifier',
    header: 'Identifier',
    width: 240,
    sortable: true,
    cell: (row) => (
      <span className={styles.identifier} title={row.identifier}>
        {row.identifier}
      </span>
    ),
  },
  {
    id: 'version',
    header: 'Version',
    kind: 'number',
    width: 104,
    sortable: true,
    cell: (row) => <TableNumber value={row.current_version} />,
  },
  {
    id: 'updated',
    header: 'Last saved',
    width: 148,
    sortable: true,
    firstSort: 'descending',
    cell: (row) =>
      row.updated_at ? (
        <time dateTime={row.updated_at} className={styles.date}>
          {shortMoment(row.updated_at)}
        </time>
      ) : (
        <TableNumber value={null} />
      ),
  },
];

export function LayoutsPage({ id, editable }: { id?: string; editable: boolean }) {
  return id ? (
    <LayoutDetail key={id} id={id} editable={editable} />
  ) : (
    <LayoutList editable={editable} />
  );
}

function LayoutList({ editable }: { editable: boolean }) {
  const query = useApi<Layout[]>('layouts');
  const [creating, setCreating] = useState(false);
  const rows = useRows(query.data ?? [], {
    text: (row) => `${row.name} ${row.identifier}`,
    sorts: {
      name: (row) => row.name,
      identifier: (row) => row.identifier,
      version: (row) => row.current_version,
      updated: (row) => (row.updated_at ? Date.parse(row.updated_at) : null),
    },
    first: { column: 'updated', direction: 'descending' },
    pageSize: 25,
  });
  const retry = () => void query.refetch();
  return (
    <PageBody>
      <PageHeader
        title="Layouts"
        description="The shared frame around your workflow emails. A workflow keeps the layout version it was saved with."
        primary={
          editable
            ? {
                label: 'Create layout',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: () => setCreating(true),
              }
            : undefined
        }
      />
      {query.error && query.data && (
        <Banner
          tone="red"
          action={
            <Button variant="outline" size="sm" onClick={retry}>
              Try again
            </Button>
          }
        >
          The list could not be refreshed. {query.error.message}
        </Banner>
      )}
      {query.data?.length === 0 ? (
        <EmptyState
          className={styles.empty}
          headingLevel={2}
          picture={<EmptyPicture name="campaigns" />}
          title="Give every email the same frame"
          action={
            editable && (
              <Button variant="primary" onClick={() => setCreating(true)}>
                Make a layout
              </Button>
            )
          }
        >
          {editable
            ? 'Put your header and footer in one layout, and use it in every workflow email.'
            : 'Layouts show up here as soon as someone on your team makes one.'}
        </EmptyState>
      ) : (
        <div className={styles.list}>
          <TableToolbar
            search={
              <TableSearch label="Search layouts" value={rows.text} onValueChange={rows.setText} />
            }
          />
          <DataTable
            label="Layouts"
            noun="layouts"
            loading={query.isPending}
            columns={columns}
            rows={rows.shown}
            rowId={(row) => row.id}
            rowName={(row) => row.name}
            rowHref={(row) => `/layouts/${row.identifier}`}
            total={rows.total}
            sort={rows.sort}
            onSortChange={rows.setSort}
            empty={
              query.error ? (
                <Failure error={query.error} what="Your layouts" onRetry={retry} />
              ) : (
                <NothingFound text={rows.text} onClear={() => rows.setText('')} />
              )
            }
            footer={
              rows.total > rows.pageSize ? (
                <Pagination
                  page={rows.page}
                  total={rows.total}
                  pageSize={rows.pageSize}
                  onPageChange={rows.setPage}
                />
              ) : undefined
            }
          />
        </div>
      )}
      {creating && <CreateLayout onClose={() => setCreating(false)} />}
    </PageBody>
  );
}

function LayoutDetail({ id, editable }: { id: string; editable: boolean }) {
  const query = useApi<Layout & { versions: Version[] }>(`layouts/${id}`);
  const save = useAction(`layouts/${id}`, 'PUT');
  const newest = query.data?.versions[0];
  const initial = newest && { html: newest.html, translations: newest.translations };
  const draft = useEditorDraft(`layout:${id}`, initial, query.isError);
  const pending = save.isPending || draft.pending;
  if (query.isPending) return <WaitingPage />;
  if (!query.data || !draft.value)
    return (
      <MissingPage
        error={query.error}
        what="layout"
        list={{ label: 'All layouts', href: '/layouts' }}
        onRetry={() => void query.refetch()}
      />
    );
  const { name, current_version: current, versions } = query.data;
  const { html, translations } = draft.value;
  const bodies = html.split('{{{body}}}').length - 1;
  const store = async () => {
    if (pending || !editable) return;
    const finish = draft.startSaving();
    try {
      await save.mutateAsync({ identifier: id, name, html, translations });
      draft.saved({ html, translations });
    } catch {
      return;
    } finally {
      finish();
    }
  };
  return (
    <PageBody>
      <PageTrail items={[{ label: name }]} />
      <PageHeader
        title={name}
        description={`Version ${current} · ${id}`}
        status={
          <SaveStatus
            className={styles.saveState}
            state={pending ? 'saving' : save.error ? 'failed' : draft.dirty ? 'idle' : 'saved'}
            time={newest?.created_at && shortMoment(newest.created_at)}
          />
        }
      />
      {query.error && (
        <Banner
          tone="red"
          action={
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        >
          {words(query.error)}
        </Banner>
      )}
      {!editable && (
        <Banner tone="neutral" icon={<Eye size={18} />}>
          You can look at this layout but not change it.
        </Banner>
      )}
      <div className={styles.halves}>
        <SectionCard title="Code">
          <div className={styles.stack}>
            <Field
              label="Layout HTML"
              help="Your email takes the place of {{{body}}}. Contact details cannot be used here."
              error={
                bodies === 1
                  ? undefined
                  : bodies
                    ? `{{{body}}} appears ${bodies} times. Keep it once.`
                    : 'Add {{{body}}} where the email should appear.'
              }
            >
              <Textarea
                spellCheck={false}
                maxHeight={560}
                className={`${styles.code} ${styles.tall}`}
                value={html}
                disabled={!editable || pending}
                onChange={(event) =>
                  draft.setValue((now) => ({ ...now, html: event.target.value }))
                }
              />
            </Field>
            <Switch
              label="Enable layout translations"
              description="Replace {{t.key}} in this layout with the words of the contact's language."
              checked={translations}
              disabled={!editable || pending}
              onCheckedChange={(on) => draft.setValue((now) => ({ ...now, translations: on }))}
            />
          </div>
        </SectionCard>
        <div className={styles.side}>
          <SectionCard
            title="Preview"
            note="Workflows keep their version. Pick the new one in the workflow to use it."
          >
            <div className={styles.paper}>
              <iframe
                title="Layout preview"
                sandbox=""
                srcDoc={emailPreview(
                  html.replace('{{{body}}}', '<p>Your email content appears here.</p>'),
                )}
              />
            </div>
          </SectionCard>
          <SectionCard title="Versions">
            <ul className={styles.versions}>
              {versions.map((item) => (
                <li key={item.version}>
                  <span className={styles.version}>
                    Version {item.version}
                    {item.created_at && (
                      <span className={styles.note}>{momentText(item.created_at)}</span>
                    )}
                  </span>
                  {item.version === current ? (
                    <span className={styles.note}>Latest</span>
                  ) : (
                    editable && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        aria-label={`Use the code of version ${item.version}`}
                        onClick={() =>
                          draft.setValue({ html: item.html, translations: item.translations })
                        }
                      >
                        Use this code
                      </Button>
                    )
                  )}
                </li>
              ))}
            </ul>
          </SectionCard>
        </div>
      </div>
      {editable && (
        <SaveDock
          count={draft.dirty ? Math.max(1, countFieldChanges(initial!, draft.value)) : 0}
          saving={pending}
          error={save.error}
          label="Save layout version"
          onSave={() => void store()}
          onDiscard={() => {
            draft.discard();
            save.reset();
          }}
        />
      )}
    </PageBody>
  );
}

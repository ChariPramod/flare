'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { PencilLine, Plus, Trash2 } from 'lucide-react';
import { api, useAction, useApi } from '../lib/api';
import { emailPreview } from '../lib/email-preview';
import { FormDialog } from './audience-parts';
import { shortMoment } from './campaign-model';
import { nameList } from './content-names';
import {
  CursorPages,
  Failure,
  MissingPage,
  NothingFound,
  useReload,
  WaitingPage,
} from './content-parts';
import { VersionList, type Version } from './content-versions';
import styles from './content-pages.module.css';
import { useEditorDraft } from './drafts';
import { StatusPill } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DataTable, TableNumber, TableTitle, type TableColumn } from './ds/data-table';
import {
  ConfirmDialog,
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
import { SaveStatus } from './ds/save-status';
import { Switch } from './ds/switch';
import { TableSearch, TableToolbar } from './ds/table-toolbar';
import { Field, Input } from './ds/text-field';
import { TextLink } from './ds/text-link';
import { Textarea } from './ds/textarea';
import { toast } from './ds/toast';
import { PageTrail } from './page-trail';
import { SaveDock } from './save-dock';
import { useTyped, writeAddress, type CursorPage } from './sending-list';
import { ProblemBanner, ReadOnly } from './sending-parts';
import { countFieldChanges } from './template-changes';

type LayoutRow = {
  id: string;
  identifier: string;
  name: string;
  version: number;
  workflows: number;
  updated_at: string;
};
type LayoutUse = {
  workflows: { id: string; name: string; status: 'active' | 'inactive'; version: number }[];
};
type Saved = { version: number; html: string; translations: boolean; created_at?: string };
type Layout = {
  id: string;
  identifier: string;
  name: string;
  current_version: number;
  versions: Saved[];
};

export const readOnlyWords = (what: string, writable: boolean) =>
  writable
    ? `Edit ${what} in Development. Publish changes brings them to Production.`
    : `You can look at ${what} but not change them. Changing them needs the editor, admin or owner role.`;

const framed = (html: string) =>
  emailPreview(html.replace('{{{body}}}', '<p>Your email content appears here.</p>'));

function CreateLayout({ onClose }: { onClose: () => void }) {
  const create = useAction<{ identifier: string }>('layouts', 'POST', false, {
    successMessage: 'Layout created',
  });
  const router = useRouter();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const created = await create.mutateAsync({
        identifier: data.get('identifier'),
        name: data.get('name'),
        html: '<main>{{{body}}}</main>',
        translations: false,
      });
      router.push(`/layouts/${created.identifier}`);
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

const columns: TableColumn<LayoutRow>[] = [
  {
    id: 'name',
    header: 'Layout',
    cell: (row) => (
      <TableTitle title={<span title={row.name}>{row.name}</span>} detail={row.identifier} />
    ),
  },
  {
    id: 'used',
    header: 'Used by',
    width: 148,
    cell: (row) =>
      row.workflows
        ? `${row.workflows.toLocaleString()} ${row.workflows === 1 ? 'workflow' : 'workflows'}`
        : 'No workflow',
  },
  {
    id: 'version',
    header: 'Version',
    kind: 'number',
    width: 104,
    cell: (row) => <TableNumber value={row.version} />,
  },
  {
    id: 'updated',
    header: 'Last saved',
    width: 148,
    cell: (row) => (
      <time dateTime={row.updated_at} className={styles.date}>
        {shortMoment(row.updated_at)}
      </time>
    ),
  },
];

export function LayoutsPage({
  id,
  writable,
  editable,
}: {
  id?: string;
  writable: boolean;
  editable: boolean;
}) {
  return id ? (
    <LayoutDetail key={id} id={id} writable={writable} editable={editable} />
  ) : (
    <LayoutList writable={writable} editable={editable} />
  );
}

function LayoutList({ writable, editable }: { writable: boolean; editable: boolean }) {
  const params = useSearchParams();
  const search = params.get('q') ?? '';
  const after = params.get('after') ?? '';
  const [creating, setCreating] = useState(false);
  const query = useApi<CursorPage<LayoutRow>>(
    `platform/layouts?${new URLSearchParams({
      limit: '25',
      ...(search && { search }),
      ...(after && { after }),
    })}`,
    undefined,
    true,
  );
  const [text, type] = useTyped(search, (q) => writeAddress('', { q, after: '' }));
  const rows = query.data?.data ?? [];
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
      {!editable && <ReadOnly>{readOnlyWords('layouts', writable)}</ReadOnly>}
      {query.error && rows.length > 0 && (
        <ProblemBanner
          title="The list could not be refreshed"
          error={query.error}
          onRetry={retry}
        />
      )}
      {query.data && !query.isPlaceholderData && !rows.length && !search && !after ? (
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
            : 'There is no layout here yet.'}
        </EmptyState>
      ) : (
        <div className={styles.list}>
          <TableToolbar
            search={
              <TableSearch
                label="Search layouts"
                value={text}
                loading={query.isFetching && query.isPlaceholderData}
                onValueChange={type}
              />
            }
          />
          <DataTable
            label="Layouts"
            noun="layouts"
            lines={2}
            loading={query.isPending}
            refreshing={query.isPlaceholderData}
            columns={columns}
            rows={rows}
            rowId={(row) => row.id}
            rowName={(row) => row.name}
            rowHref={(row) => `/layouts/${row.identifier}`}
            empty={
              query.error ? (
                <Failure error={query.error} what="Your layouts" onRetry={retry} />
              ) : (
                <NothingFound
                  text={search}
                  onClear={() => writeAddress('', { q: '', after: '' })}
                />
              )
            }
            footer={
              (after || query.data?.has_more) && (
                <CursorPages
                  noun="layouts"
                  after={after}
                  last={rows.at(-1)?.id}
                  hasMore={Boolean(query.data?.has_more) && !query.isPlaceholderData}
                  onTurn={(next) => writeAddress('', { after: next }, 'push')}
                />
              )
            }
          />
        </div>
      )}
      {creating && <CreateLayout onClose={() => setCreating(false)} />}
    </PageBody>
  );
}

function OldLayout({
  saved,
  editable,
  unsaved,
  onClose,
  onRestore,
}: {
  saved: Saved;
  editable: boolean;
  unsaved: boolean;
  onClose: () => void;
  onRestore: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const restore = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await onRestore();
      onClose();
    } catch (problem) {
      setError(problem);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent size="wide">
        <DialogHeader
          title={`Version ${saved.version}`}
          description={
            !editable
              ? 'An earlier version of this layout.'
              : unsaved
                ? 'Restoring saves it as a new version and drops your unsaved changes.'
                : 'Restoring saves it as a new version. No version is lost.'
          }
          closeDisabled={busy}
        />
        <DialogBody>
          <div className={styles.stack}>
            <div className={`${styles.paper} ${styles.tallPaper}`}>
              <iframe title="Old layout preview" sandbox="" srcDoc={framed(saved.html)} />
            </div>
            <Field label="Code of this version">
              <Textarea
                readOnly
                spellCheck={false}
                maxHeight={240}
                className={styles.code}
                value={saved.html}
              />
            </Field>
            <ProblemBanner error={error} title="It was not restored" />
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>
              Close
            </Button>
          </DialogClose>
          {editable && (
            <Button variant="primary" loading={busy} onClick={() => void restore()}>
              Restore this version
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LayoutDetail({
  id,
  writable,
  editable,
}: {
  id: string;
  writable: boolean;
  editable: boolean;
}) {
  const router = useRouter();
  const query = useApi<Layout>(`layouts/${id}`);
  const use = useApi<LayoutUse>(`platform/layouts/${id}`);
  const save = useAction(`layouts/${id}`, 'PUT', false, { successMessage: 'Layout saved' });
  const reload = useReload('layouts');
  const change = useAction(`platform/layouts/${id}`, 'PATCH', false, {
    successMessage: 'Name saved',
  });
  const remove = useAction(`platform/layouts/${id}`, 'DELETE', false, {
    successMessage: 'Layout deleted',
  });
  const [shown, setShown] = useState<number>();
  const [panel, setPanel] = useState<'name' | 'delete'>();
  const [nameError, setNameError] = useState<string>();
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
  const old = versions.find(({ version }) => version === shown);
  const users = use.data?.workflows ?? [];
  const close = () => setPanel(undefined);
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
        actions={
          editable
            ? [
                {
                  label: 'Rename',
                  icon: <PencilLine size={16} aria-hidden="true" />,
                  onSelect: () => setPanel('name'),
                },
                {
                  label: 'Delete',
                  icon: <Trash2 size={16} aria-hidden="true" />,
                  danger: true,
                  disabled: use.isPending,
                  onSelect: () => setPanel('delete'),
                },
              ]
            : []
        }
      />
      <ProblemBanner
        error={query.error}
        title="This may be out of date"
        onRetry={() => void query.refetch()}
      />
      {!editable && <ReadOnly>{readOnlyWords('layouts', writable)}</ReadOnly>}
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
                readOnly={!editable}
                disabled={pending}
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
          <SectionCard title="Preview">
            <div className={styles.paper}>
              <iframe title="Layout preview" sandbox="" srcDoc={framed(html)} />
            </div>
          </SectionCard>
          <SectionCard
            title="Used by"
            note={
              users.some(({ version }) => version !== current)
                ? 'A workflow keeps its version. Pick the new one in the workflow to use it.'
                : undefined
            }
          >
            {users.length ? (
              <ul className={styles.users}>
                {users.map((row) => (
                  <li key={`${row.id}:${row.version}`}>
                    <span className={styles.user}>
                      <TextLink href={`/workflows/${row.id}`} variant="inherit">
                        {row.name}
                      </TextLink>
                      <span className={styles.note}>
                        {row.version === current
                          ? 'Uses the latest version'
                          : `Still uses version ${row.version}`}
                      </span>
                    </span>
                    <StatusPill tone={row.status === 'active' ? 'sage' : 'neutral'}>
                      {row.status === 'active' ? 'Active' : 'Off'}
                    </StatusPill>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.note}>
                {use.error
                  ? 'Flare could not check which workflows use it.'
                  : use.isPending
                    ? 'Checking…'
                    : 'No workflow uses this layout. Pick it in the email step of a workflow.'}
              </p>
            )}
          </SectionCard>
          <SectionCard title="Versions">
            <VersionList<Version>
              path={`platform/layouts/${id}`}
              actions={(row) =>
                !row.current &&
                versions.some(({ version }) => version === row.version) && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Open version ${row.version}`}
                    onClick={() => setShown(row.version)}
                  >
                    Open
                  </Button>
                )
              }
            />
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
      {old && (
        <OldLayout
          key={old.version}
          saved={old}
          editable={editable}
          unsaved={draft.dirty}
          onClose={() => setShown(undefined)}
          onRestore={async () => {
            await api(`platform/layouts/${id}/versions/${old.version}/restore`, 'POST');
            draft.discard();
            toast.success(`Version ${old.version} is restored`);
            await reload();
          }}
        />
      )}
      <FormDialog
        open={panel === 'name'}
        onClose={() => {
          setNameError(undefined);
          close();
        }}
        title="Rename layout"
        description="Only the name changes. The identifier stays the same."
        submitLabel="Save"
        submit={(form) => {
          const next = String(form.get('name')).trim();
          setNameError(next ? undefined : 'Give the layout a name.');
          return next ? change.mutateAsync({ name: next }).then(() => undefined) : undefined;
        }}
      >
        <Field label="Layout name" error={nameError}>
          <Input name="name" maxLength={120} defaultValue={name} />
        </Field>
      </FormDialog>
      <Dialog open={panel === 'delete' && users.length > 0} onOpenChange={close}>
        <DialogContent>
          <DialogHeader
            title="This layout is in use"
            description={`It frames the emails of ${nameList(users.map((row) => row.name))}. Give ${users.length === 1 ? 'that workflow' : 'those workflows'} another layout first.`}
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Close</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={panel === 'delete' && !users.length}
        onOpenChange={close}
        title={`Delete “${name}”?`}
        description="Every version of it is deleted too. This cannot be undone."
        confirmLabel="Delete layout"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await remove.mutateAsync(undefined);
          draft.discard();
          router.push('/layouts');
        }}
      />
    </PageBody>
  );
}

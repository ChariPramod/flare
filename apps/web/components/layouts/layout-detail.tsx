'use client';

import { Code, PencilLine, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, useAction, useApi } from '../../lib/api';
import { ApiRequestDialog } from '../api-request';
import { FormDialog } from '../audience-parts';
import { shortMoment } from '../campaign-model';
import { nameList } from '../content-names';
import styles from '../content-pages.module.css';
import { MissingPage, useReload, WaitingPage } from '../content-parts';
import { VersionList, type Version } from '../content-versions';
import { useEditorDraft } from '../drafts';
import { Button } from '../ds/button';
import {
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '../ds/dialog';
import { PageHeader } from '../ds/page-header';
import { PageBody, SectionCard } from '../ds/page-layout';
import { SaveStatus } from '../ds/save-status';
import { Switch } from '../ds/switch';
import { Field, Input } from '../ds/text-field';
import { Textarea } from '../ds/textarea';
import { toast } from '../ds/toast';
import { readOnlyWords } from '../read-only-words';
import { PageTrail } from '../page-trail';
import { SaveDock } from '../save-dock';
import { ProblemBanner, ReadOnly } from '../sending-parts';
import { countFieldChanges } from '../template-changes';
import type { Layout, LayoutUse } from './layout-model';
import { LayoutPreview } from './layout-preview';
import { LayoutUses } from './layout-uses';
import { OldLayout } from './old-layout';

export function LayoutDetail({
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
  const use = useApi<{ workflows: LayoutUse[] }>(`platform/layouts/${id}`);
  const save = useAction(`layouts/${id}`, 'PUT', false, { successMessage: 'Layout saved' });
  const reload = useReload('layouts');
  const change = useAction(`platform/layouts/${id}`, 'PATCH', false, {
    successMessage: 'Name saved',
  });
  const remove = useAction(`platform/layouts/${id}`, 'DELETE', false, {
    successMessage: 'Layout deleted',
  });
  const [code, setCode] = useState(false);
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
        actions={[
          { label: 'API request', icon: <Code size={16} />, onSelect: () => setCode(true) },
          ...(editable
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
            : []),
        ]}
      />
      <ProblemBanner
        error={query.error}
        title="This may be out of date"
        onRetry={() => void query.refetch()}
      />
      {!editable && <ReadOnly>{readOnlyWords('layouts', writable)}</ReadOnly>}
      <div className={styles.halves}>
        <SectionCard title="Code" data-tour="layouts-code">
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
          <LayoutPreview id={id} html={html} translations={translations} users={users} />
          <LayoutUses
            id={id}
            current={current}
            unsaved={draft.dirty}
            users={users}
            state={use.data ? 'ready' : use.error ? 'failed' : 'waiting'}
            editable={editable}
          />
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
      <ApiRequestDialog
        open={code}
        onOpenChange={setCode}
        title="Save this layout from your code"
        description="Keep the HTML in your repository and send it when you deploy. Each request makes a new version."
        call={{
          method: 'PUT',
          path: `/v1/layouts/${encodeURIComponent(id)}`,
          body: { identifier: id, name, html, translations },
        }}
      />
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

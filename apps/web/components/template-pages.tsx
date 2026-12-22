'use client';
import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  History,
  Megaphone,
  Palette,
  PencilLine,
  Send,
  Trash2,
  Upload,
  Waypoints,
} from 'lucide-react';
import { api, isMissing, pretty, useApi } from '../lib/api';
import { FormDialog } from './audience-parts';
import { momentText, shortMoment } from './campaign-model';
import { Connections } from './connections';
import { EditorSkeleton, MissingPage, useReload, Waiting, WaitingPage } from './content-parts';
import { useDrafts, useEditorDraft } from './drafts';
import { Badge } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { PageHeader, type PageAction } from './ds/page-header';
import { PageBody, SectionCard } from './ds/page-layout';
import { SaveStatus } from './ds/save-status';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { toast } from './ds/toast';
import type { SavedDesign } from './email-builder/design';
import { SafeEmailPreview } from './email-builder/safe-email-preview';
import { SubjectField } from './email-builder/subject-field';
import { PageTrail } from './page-trail';
import { holdFocus, SaveDock } from './save-dock';
import { ProblemBanner, ReadOnly } from './sending-parts';
import { countDesignChanges, countFieldChanges } from './template-changes';
import { TemplateCode } from './template-code';
import { TemplateList } from './template-list';
import {
  fallbacksOf,
  variablesFrom,
  type PublishedTemplate,
  type TemplateRecord,
} from './template-model';
import { TemplatePreview } from './template-preview';
import styles from './template-pages.module.css';
import { TestTemplate } from './template-test';
import { DeleteTemplate, TemplateUsage } from './template-usage';
import { CompareVersions, TemplateVersions, type Pair } from './template-versions';

export { SafeEmailPreview };

const waiting = () => (
  <Waiting>
    <EditorSkeleton height={560} />
  </Waiting>
);
const EmailBuilder = dynamic(() => import('./email-builder/email-builder'), {
  ssr: false,
  loading: waiting,
});
const StarterPicker = dynamic(() => import('./email-builder/starter-picker'), {
  ssr: false,
  loading: waiting,
});

type Fields = {
  subject: string;
  html: string;
  text: string;
  variables: string;
  design: SavedDesign | null;
};
type Panel = 'test' | 'versions' | 'compare' | 'usage' | 'delete' | 'design' | 'name' | 'publish';

const publishedFields = (data: PublishedTemplate): Fields => ({
  subject: data.subject,
  html: data.html,
  text: data.text_body ?? '',
  variables: pretty(data.variables),
  design: data.design ?? null,
});
const draftFields = (data: TemplateRecord): Fields => ({
  subject: data.subject ?? '',
  html: data.html,
  text: data.text ?? '',
  variables: pretty(fallbacksOf(data.variables)),
  design: null,
});

function countChanges(saved: Fields, current: Fields) {
  if (!saved.design || !current.design) return countFieldChanges(saved, current);
  return (
    countDesignChanges(saved.design, current.design) + Number(saved.subject !== current.subject)
  );
}

export function TemplatesPage({
  id,
  writable,
  editable,
}: {
  id?: string;
  writable: boolean;
  editable: boolean;
}) {
  return id ? (
    <TemplateEditor key={id} id={id} writable={writable} editable={editable} />
  ) : (
    <TemplateList writable={writable} editable={editable} />
  );
}

function StartDesign({
  open,
  onOpenChange,
  onStart,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStart: (start: string) => Promise<void>;
}) {
  const [start, setStart] = useState('announcement');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="wide">
        <DialogHeader
          title="Start a visual design?"
          description="The new design replaces the HTML and text on this page. Nothing is saved until you save a new version."
        />
        <DialogBody>
          <StarterPicker value={start} onChange={setStart} />
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Keep the HTML</Button>
          </DialogClose>
          <Button variant="primary" onClick={() => void onStart(start)}>
            Start designing
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PublishDialog({
  open,
  first,
  onClose,
  onPublish,
}: {
  open: boolean;
  first: boolean;
  onClose: () => void;
  onPublish: (note: string) => Promise<void>;
}) {
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={first ? 'Publish this template?' : 'Publish your changes?'}
      description={
        first
          ? 'It becomes version 1, and campaigns, automations and workflows can use it.'
          : 'This makes a new version. Emails sent from now on use it, unless something is set to an older version.'
      }
      submitLabel="Publish"
      submit={(form) => onPublish(String(form.get('note')).trim())}
    >
      <Field label="What changed" optional help="Kept with the version, for you and your team.">
        <Input name="note" maxLength={200} placeholder="New footer and a shorter intro" />
      </Field>
    </FormDialog>
  );
}

function RenameDialog({
  template,
  open,
  onClose,
}: {
  template: TemplateRecord;
  open: boolean;
  onClose: () => void;
}) {
  const reload = useReload('templates');
  const [problems, setProblems] = useState<{ name?: string; alias?: string }>({});
  const submit = (form: FormData) => {
    const name = String(form.get('name')).trim();
    const alias = String(form.get('alias')).trim();
    const found = {
      name: name ? undefined : 'Give the template a name.',
      alias:
        !alias || /^[a-z][a-z0-9_-]{1,99}$/.test(alias)
          ? undefined
          : 'Use small letters, numbers, - and _, starting with a letter.',
    };
    setProblems(found);
    if (found.name || found.alias) return undefined;
    return api(`platform/templates/${template.id}`, 'PATCH', { name, alias: alias || null }).then(
      async () => {
        await reload();
        toast.success('Name saved');
      },
    );
  };
  return (
    <FormDialog
      open={open}
      onClose={() => {
        setProblems({});
        onClose();
      }}
      title="Name and identifier"
      description="Code that sends this template by its identifier needs the new one when you change it."
      submitLabel="Save"
      submit={submit}
    >
      <Field label="Template name" error={problems.name}>
        <Input name="name" maxLength={120} defaultValue={template.name} />
      </Field>
      <Field label="Template identifier" optional error={problems.alias}>
        <Input
          mono
          name="alias"
          maxLength={100}
          spellCheck={false}
          autoCapitalize="none"
          defaultValue={template.alias ?? ''}
        />
      </Field>
    </FormDialog>
  );
}

function TemplateEditor({
  id,
  writable,
  editable,
}: {
  id: string;
  writable: boolean;
  editable: boolean;
}) {
  const client = useQueryClient();
  const reload = useReload('templates');
  const drafts = useDrafts();
  const mounted = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const [version, setVersion] = useState('');
  const root = `platform/templates/${id}`;
  const record = useApi<TemplateRecord>(root);
  const live = useApi<PublishedTemplate>(`templates/${id}`);
  const old = useApi<PublishedTemplate>(`templates/${id}${version ? `?version=${version}` : ''}`);
  const [error, setError] = useState<unknown>();
  const [panel, setPanel] = useState<Panel>();
  const [pair, setPair] = useState<Pair>({ from: 1, to: 1 });
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    mounted.current = true;
    const restore = () => setVersion(new URLSearchParams(location.search).get('version') ?? '');
    restore();
    window.addEventListener('popstate', restore);
    return () => {
      mounted.current = false;
      window.removeEventListener('popstate', restore);
    };
  }, []);
  const settled = live.data || isMissing(live.error);
  const initial =
    record.data && settled
      ? live.data?.design
        ? publishedFields(live.data)
        : draftFields(record.data)
      : undefined;
  const draft = useEditorDraft<Fields>(
    `template:${id}`,
    initial,
    record.isError || (live.isError && !isMissing(live.error)),
  );
  const about = record.data;
  const failure = record.error ?? (settled ? null : live.error);
  if (!about || !settled)
    return failure ? (
      <MissingPage
        error={failure}
        what="template"
        list={{ label: 'All templates', href: '/templates' }}
        onRetry={() => {
          void record.refetch();
          void live.refetch();
        }}
      />
    ) : (
      <WaitingPage />
    );
  const latest = live.data?.current_version ?? 0;
  const past = Boolean(version);
  const fields = past ? old.data && publishedFields(old.data) : draft.value;
  const pending = busy || draft.pending;
  const code = !fields?.design;
  const wasDesigned = Boolean(live.data?.design);
  const drafting = !draft.value?.design && !wasDesigned;
  const changeable = drafting ? writable : editable;
  const readOnly = past || !changeable;
  const waitingDraft = drafting && about.has_unpublished_versions;
  const savedAt = past
    ? live.data?.versions.find((item) => String(item.version) === version)?.created_at
    : about.updated_at;
  const close = () => setPanel(undefined);
  const set = (change: Partial<Fields>) => draft.setValue((current) => ({ ...current, ...change }));
  const goTo = (next: string, how: 'push' | 'replace') => {
    setVersion(next);
    setError(undefined);
    const url = new URL(location.href);
    if (next) url.searchParams.set('version', next);
    else url.searchParams.delete('version');
    if (how === 'push') history.pushState(null, '', url);
    else history.replaceState(null, '', url);
  };
  const choose = (next: string) => {
    if (next !== version) goTo(next, 'push');
  };
  const watchEditor = () => {
    const submittedLocation = location.href;
    const generation = drafts.generation();
    return {
      sameSession: () => drafts.generation() === generation,
      sameEditor: () =>
        mounted.current &&
        location.href === submittedLocation &&
        drafts.generation() === generation,
    };
  };
  const contentOf = ({ subject, html, text, variables }: Fields) => ({
    subject,
    html,
    text: text || null,
    variables: variablesFrom(variables, about.variables),
  });
  const store = async (value: Fields) => {
    if (drafting) return api(root, 'PATCH', contentOf(value));
    const { design, subject, html, text, variables } = value;
    const content = design
      ? { subject, ...(await import('./email-builder/prepare')).renderSaved(design, subject) }
      : { subject, html, text: text || undefined, variables: JSON.parse(variables) };
    await api(`templates/${id}/versions`, 'POST', { ...content, design });
    if (about.has_unpublished_versions)
      await api(
        root,
        'PATCH',
        contentOf({
          ...value,
          html: content.html,
          text: content.text ?? '',
          variables: pretty(content.variables),
        }),
      );
  };
  const save = async () => {
    const value = draft.value;
    if (!value || pending || readOnly || !form.current!.reportValidity()) return false;
    const { sameSession, sameEditor } = watchEditor();
    const giveFocusBack = holdFocus();
    setBusy(true);
    const finish = draft.startSaving();
    setError(undefined);
    try {
      await store(value);
      if (sameSession()) await reload();
      draft.saved(value, value);
      return true;
    } catch (problem) {
      if (sameEditor()) setError(problem);
      return false;
    } finally {
      finish();
      if (mounted.current) setBusy(false);
      giveFocusBack();
    }
  };
  const publish = async (note: string) => {
    if (draft.dirty) {
      await api(root, 'PATCH', contentOf(draft.value!));
      draft.saved(draft.value!, draft.value!);
    }
    await api(`${root}/publish`, 'POST', note ? { note } : {});
    toast.success(`Version ${latest + 1} is published`);
    await reload();
  };
  const takeVersion = async () => {
    const { sameEditor } = watchEditor();
    if (drafting) {
      await api(`${root}/versions/${version}/restore`, 'POST');
      toast.success(`Version ${version} is back in the draft`, {
        description: 'Publish it when it looks right.',
      });
    } else {
      await store(publishedFields(old.data!));
      toast.success(`Version ${version} is saved again as version ${latest + 1}`);
    }
    draft.discard();
    if (sameEditor()) goTo('', 'replace');
    await client.invalidateQueries({ queryKey: ['api', root] });
    await reload();
  };
  const state = pending ? 'saving' : error ? 'failed' : draft.dirty ? 'idle' : 'saved';
  const canPublish = drafting && writable && !past;
  const actions: PageAction[] = [
    ...(writable
      ? [
          {
            label: 'Send a test',
            icon: <Send size={16} aria-hidden="true" />,
            disabled: pending || (draft.dirty && !past),
            onSelect: () => setPanel('test'),
          },
        ]
      : []),
    ...(latest && writable
      ? [
          {
            label: 'Use in a campaign',
            icon: <Megaphone size={16} aria-hidden="true" />,
            href: `/broadcasts?create=1&template_id=${encodeURIComponent(id)}`,
          },
        ]
      : []),
    ...(latest
      ? [
          {
            label: 'Versions',
            icon: <History size={16} aria-hidden="true" />,
            onSelect: () => setPanel('versions'),
          },
        ]
      : []),
    ...(editable && code && !past
      ? [
          {
            label: 'Use the visual editor',
            icon: <Palette size={16} aria-hidden="true" />,
            disabled: pending,
            onSelect: () => setPanel('design'),
          },
        ]
      : []),
    {
      label: 'Where it is used',
      icon: <Waypoints size={16} aria-hidden="true" />,
      onSelect: () => setPanel('usage'),
    },
    ...(writable
      ? [
          {
            label: 'Name and identifier',
            icon: <PencilLine size={16} aria-hidden="true" />,
            onSelect: () => setPanel('name'),
          },
          {
            label: 'Delete',
            icon: <Trash2 size={16} aria-hidden="true" />,
            danger: true,
            onSelect: () => setPanel('delete'),
          },
        ]
      : []),
  ];
  const place = past
    ? `Version ${version}`
    : !latest
      ? 'Draft'
      : waitingDraft
        ? `Draft, version ${latest} is published`
        : `Version ${latest}`;
  return (
    <PageBody>
      <PageTrail items={[{ label: about.name }]} />
      <PageHeader
        className={styles.header}
        back={{ label: 'Templates', href: '/templates' }}
        title={about.name}
        status={
          !past && (
            <SaveStatus
              className={styles.saveState}
              state={state}
              time={savedAt && shortMoment(savedAt)}
            />
          )
        }
        description={about.alias ? `${place} · ${about.alias}` : place}
        primary={
          canPublish
            ? {
                label: 'Publish',
                icon: <Upload size={16} aria-hidden="true" />,
                disabled: pending || !(about.has_unpublished_versions || draft.dirty),
                onSelect: () => setPanel('publish'),
              }
            : undefined
        }
        actions={actions}
      />
      {(record.error || (past && old.error)) && (
        <ProblemBanner
          title={
            past && !old.data ? `Version ${version} could not be loaded` : 'This may be out of date'
          }
          error={record.error ?? old.error}
          onRetry={() => {
            void record.refetch();
            void old.refetch();
          }}
        />
      )}
      {!changeable && (
        <ReadOnly>
          {writable
            ? 'Visual designs are edited in Development. Publish changes brings them here.'
            : 'You can look at this email but not change it. Changing it needs the editor, admin or owner role.'}
        </ReadOnly>
      )}
      {past && (
        <Banner
          tone="blue"
          title={`This is version ${version}${savedAt ? `, saved ${momentText(savedAt)}` : ''}`}
          action={
            <span className={styles.ways}>
              <Button variant="outline" size="sm" onClick={() => choose('')}>
                {waitingDraft || draft.dirty ? 'Back to the draft' : 'Back to the latest'}
              </Button>
              {changeable && old.data && (
                <Button variant="outline" size="sm" onClick={() => setAsking(true)}>
                  Use this version again
                </Button>
              )}
            </span>
          }
        >
          A version never changes. To edit it, use it again first.
        </Banner>
      )}
      {!fields && !old.error && waiting()}
      {fields && (
        <form ref={form} data-tour="templates-editor" onSubmit={(event) => event.preventDefault()}>
          <fieldset className={styles.fields} disabled={pending} inert={pending && !code}>
            {fields.design ? (
              <>
                <SubjectField
                  label="Subject"
                  value={fields.subject}
                  readOnly={readOnly}
                  onChange={(subject) => set({ subject })}
                />
                <EmailBuilder
                  key={version || 'latest'}
                  value={fields.design}
                  subject={fields.subject}
                  disabled={readOnly}
                  onChange={(design, { html, text, variables }) =>
                    set({ design, html, text, variables: pretty(variables) })
                  }
                  onUseHtml={(rendered) =>
                    set({
                      design: null,
                      ...(rendered && { ...rendered, variables: pretty(rendered.variables) }),
                    })
                  }
                />
              </>
            ) : (
              <div className={styles.halves}>
                <SectionCard title="Code" action={<Badge variant="outline">HTML</Badge>}>
                  <div className={styles.stack}>
                    <Field label="Subject">
                      <Input
                        name="subject"
                        value={fields.subject}
                        readOnly={readOnly}
                        onChange={(event) => set({ subject: event.target.value })}
                      />
                    </Field>
                    <Field label="HTML">
                      <Textarea
                        name="html"
                        spellCheck={false}
                        maxHeight={560}
                        className={`${styles.code} ${styles.tall}`}
                        value={fields.html}
                        readOnly={readOnly}
                        onChange={(event) => set({ html: event.target.value })}
                      />
                    </Field>
                    <Field label="Plain text">
                      <Textarea
                        name="text"
                        value={fields.text}
                        readOnly={readOnly}
                        onChange={(event) => set({ text: event.target.value })}
                      />
                    </Field>
                    <Field label="Variable fallbacks (JSON)">
                      <Textarea
                        name="variables"
                        spellCheck={false}
                        className={styles.code}
                        value={fields.variables}
                        readOnly={readOnly}
                        onChange={(event) => set({ variables: event.target.value })}
                      />
                    </Field>
                    <p className={styles.note}>
                      Write <code>{'{{first_name}}'}</code> for a contact detail, or{' '}
                      <code>{'{{payload.name}}'}</code> in workflow templates. Campaigns need{' '}
                      <code>{'{{{FLARE_UNSUBSCRIBE_URL}}}'}</code>.
                    </p>
                  </div>
                </SectionCard>
                <TemplatePreview
                  id={id}
                  version={past ? Number(version) : drafting ? undefined : latest}
                  stamp={`${version}:${about.updated_at}:${latest}`}
                  unsaved={!past && draft.dirty}
                  saving={pending}
                  onSave={drafting && !readOnly ? () => void save() : undefined}
                />
              </div>
            )}
          </fieldset>
        </form>
      )}
      {!past && <TemplateCode template={about} published={latest > 0} />}
      <Connections kind="template" id={id} missing={{ workflow: null }} />
      {!readOnly && initial && draft.value && (
        <SaveDock
          count={draft.dirty ? Math.max(1, countChanges(initial, draft.value)) : 0}
          saving={pending}
          error={error}
          label={drafting ? 'Save draft' : 'Save new version'}
          onSave={() => void save()}
          onDiscard={() => {
            draft.discard();
            setError(undefined);
          }}
        />
      )}
      <PublishDialog
        open={panel === 'publish'}
        first={!latest}
        onClose={close}
        onPublish={publish}
      />
      <RenameDialog template={about} open={panel === 'name'} onClose={close} />
      <TestTemplate
        id={id}
        version={past ? Number(version) : drafting ? undefined : latest}
        from={about.from}
        open={panel === 'test'}
        onClose={close}
      />
      <TemplateUsage template={about} open={panel === 'usage'} onClose={close} />
      <DeleteTemplate template={about} leave open={panel === 'delete'} onClose={close} />
      <TemplateVersions
        id={id}
        name={about.name}
        open={panel === 'versions'}
        onClose={close}
        onView={(next) => {
          close();
          choose(String(next));
        }}
        onCompare={(next) => {
          setPair(next);
          setPanel('compare');
        }}
      />
      <CompareVersions
        key={`${pair.from}:${pair.to}`}
        id={id}
        visual={wasDesigned}
        start={pair}
        latest={latest}
        open={panel === 'compare'}
        onClose={() => setPanel('versions')}
      />
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<History size={18} aria-hidden="true" />}
        title={`Use version ${version} again?`}
        description={
          drafting
            ? waitingDraft || draft.dirty
              ? 'It replaces the draft you have now, which was never published. What people receive stays the same until you publish.'
              : 'It goes into the draft. What people receive stays the same until you publish.'
            : `It is saved as version ${latest + 1} and used from now on. No version is lost.`
        }
        confirmLabel={drafting ? 'Put it in the draft' : 'Use it again'}
        confirmVariant="primary"
        onConfirm={takeVersion}
      />
      <StartDesign
        open={panel === 'design'}
        onOpenChange={(open) => !open && close()}
        onStart={async (start) => {
          const { startFrom } = await import('./email-builder/prepare');
          const { design, html, text, variables } = startFrom(start, draft.value?.subject);
          set({ design, html, text, variables: pretty(variables) });
          close();
        }}
      />
    </PageBody>
  );
}

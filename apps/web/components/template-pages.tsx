'use client';
import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, Palette } from 'lucide-react';
import { api, useApi, pretty } from '../lib/api';
import { momentText, shortMoment } from './campaign-model';
import { EditorSkeleton, MissingPage, Waiting, WaitingPage } from './content-parts';
import { useDrafts, useEditorDraft } from './drafts';
import { Badge } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { PageHeader } from './ds/page-header';
import { PageBody, SectionCard } from './ds/page-layout';
import { SaveStatus } from './ds/save-status';
import { Select, SelectItem } from './ds/select';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import type { SavedDesign } from './email-builder/design';
import { SafeEmailPreview } from './email-builder/safe-email-preview';
import { SubjectField } from './email-builder/subject-field';
import { PageTrail } from './page-trail';
import { holdFocus, SaveDock } from './save-dock';
import { countDesignChanges, countFieldChanges } from './template-changes';
import { TemplateList } from './template-list';
import styles from './template-pages.module.css';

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

type Template = {
  id: string;
  name: string;
  identifier: string;
  current_version: number;
  version: number;
  subject: string;
  html: string;
  text_body: string | null;
  variables: Record<string, unknown>;
  design?: SavedDesign | null;
  versions: { version: number; created_at: string }[];
};
type Fields = {
  subject: string;
  html: string;
  text: string;
  variables: string;
  sample: string;
  design: SavedDesign | null;
};

const fieldsOf = (data: Template): Fields => ({
  subject: data.subject,
  html: data.html,
  text: data.text_body ?? '',
  variables: pretty(data.variables),
  sample: pretty({
    first_name: 'Alex',
    FLARE_UNSUBSCRIBE_URL: 'https://example.test/preferences',
  }),
  design: data.design ?? null,
});

function countChanges(saved: Fields, current: Fields) {
  if (!saved.design || !current.design) return countFieldChanges(saved, current);
  return (
    countDesignChanges(saved.design, current.design) + Number(saved.subject !== current.subject)
  );
}

export function TemplatesPage({ id, editable }: { id?: string; editable: boolean }) {
  return id ? (
    <TemplateEditor key={id} id={id} editable={editable} />
  ) : (
    <TemplateList editable={editable} />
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

function TemplateEditor({ id, editable }: { id: string; editable: boolean }) {
  const client = useQueryClient();
  const drafts = useDrafts();
  const { confirmNavigation } = drafts;
  const mounted = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const [version, setVersion] = useState('');
  const query = useApi<Template>(`templates/${id}${version ? `?version=${version}` : ''}`);
  const [error, setError] = useState<unknown>();
  const [previewError, setPreviewError] = useState<unknown>();
  const [preview, setPreview] = useState<{ subject: string; html: string }>();
  const [previewing, setPreviewing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [known, setKnown] = useState<Template>();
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
  const data = query.data;
  if (data && data !== known) setKnown(data);
  const initial = data ? fieldsOf(data) : undefined;
  const draft = useEditorDraft<Fields>(
    `template:${id}:${version || 'latest'}`,
    initial,
    query.isError,
  );
  const fields = draft.value;
  const pending = busy || draft.pending;
  const about = data ?? known;
  if (!about)
    return query.isPending ? (
      <WaitingPage />
    ) : (
      <MissingPage
        error={query.error}
        what="template"
        list={{ label: 'All templates', href: '/templates' }}
        onRetry={() => void query.refetch()}
      />
    );
  const latest = about.versions[0]?.version ?? about.current_version;
  const old = Boolean(version) && Number(version) !== latest;
  const savedAt = about.versions.find((item) => item.version === about.version)?.created_at;
  const set = (change: Partial<Fields>) => draft.setValue((current) => ({ ...current, ...change }));
  const choose = (next: string) => {
    if (next === version || !confirmNavigation()) return;
    setVersion(next);
    setPreview(undefined);
    setPreviewError(undefined);
    setError(undefined);
    const url = new URL(location.href);
    if (next) url.searchParams.set('version', next);
    else url.searchParams.delete('version');
    history.pushState(null, '', url);
  };
  const contentOf = async ({ design, subject, html, text, variables }: Fields) =>
    design
      ? { subject, ...(await import('./email-builder/prepare')).renderSaved(design, subject) }
      : { subject, html, text: text || undefined, variables: JSON.parse(variables) };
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
  const save = async () => {
    if (!fields || pending || !editable || !form.current!.reportValidity()) return;
    const { sameSession, sameEditor } = watchEditor();
    const giveFocusBack = holdFocus();
    setBusy(true);
    const finish = draft.startSaving();
    setError(undefined);
    try {
      await api(`templates/${id}/versions`, 'POST', {
        ...(await contentOf(fields)),
        design: fields.design,
      });
      if (sameSession())
        await client.invalidateQueries({
          predicate: (item) =>
            item.queryKey[0] === 'api' && String(item.queryKey[1]).startsWith('templates'),
        });
      draft.saved(fields, version ? initial! : fields);
      if (sameEditor()) {
        setVersion('');
        setPreview(undefined);
        const url = new URL(location.href);
        url.searchParams.delete('version');
        history.replaceState(null, '', url);
      }
    } catch (problem) {
      if (sameEditor()) setError(problem);
    } finally {
      finish();
      if (mounted.current) setBusy(false);
      giveFocusBack();
    }
  };
  const showPreview = async () => {
    const { sameEditor } = watchEditor();
    setPreviewing(true);
    setPreviewError(undefined);
    try {
      const result = await api<{ subject: string; html: string }>('template-preview', 'POST', {
        content: await contentOf(fields!),
        variables: JSON.parse(fields!.sample),
      });
      if (sameEditor()) setPreview(result);
    } catch (problem) {
      if (sameEditor()) setPreviewError(problem);
    } finally {
      if (mounted.current) setPreviewing(false);
    }
  };
  const code = !fields?.design;
  const state = pending ? 'saving' : error ? 'failed' : draft.dirty ? 'idle' : 'saved';
  return (
    <PageBody>
      <PageTrail items={[{ label: about.name }]} />
      <PageHeader
        className={styles.header}
        back={{ label: 'Templates', href: '/templates' }}
        title={about.name}
        status={
          <SaveStatus
            className={styles.saveState}
            state={state}
            time={savedAt && shortMoment(savedAt)}
          />
        }
        description={`Version ${data?.version ?? (version || latest)} · ${about.identifier}`}
        controls={
          <Select
            aria-label="Template version"
            value={version || 'latest'}
            disabled={pending}
            className={styles.versions}
            onValueChange={(next) => choose(next === 'latest' ? '' : next)}
          >
            <SelectItem value="latest">Latest version</SelectItem>
            {about.versions.map((item) => (
              <SelectItem key={item.version} value={String(item.version)}>
                Version {item.version}
              </SelectItem>
            ))}
          </Select>
        }
        actions={
          editable && fields && code
            ? [
                {
                  label: 'Use the visual editor',
                  icon: <Palette size={16} aria-hidden="true" />,
                  disabled: pending,
                  onSelect: () => setChoosing(true),
                },
              ]
            : []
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
          {query.error.message}
        </Banner>
      )}
      {!editable && (
        <Banner tone="neutral" icon={<Eye size={18} />}>
          You can look at this email but not change it.
        </Banner>
      )}
      {old && data && (
        <Banner
          tone="blue"
          title={`This is version ${version}${savedAt ? `, saved ${momentText(savedAt)}` : ''}`}
          action={
            <span className={styles.ways}>
              <Button variant="outline" size="sm" onClick={() => choose('')}>
                Back to the latest
              </Button>
              {editable && !draft.dirty && (
                <Button variant="outline" size="sm" loading={pending} onClick={() => void save()}>
                  Use this version again
                </Button>
              )}
            </span>
          }
        >
          {editable
            ? `Saving here makes version ${latest + 1}. Version ${version} itself never changes.`
            : `The latest is version ${latest}.`}
        </Banner>
      )}
      {!fields && query.isPending && waiting()}
      {data && fields && (
        <form ref={form} onSubmit={(event) => event.preventDefault()}>
          <fieldset className={styles.fields} disabled={pending} inert={pending && !code}>
            {fields.design ? (
              <>
                <SubjectField
                  label="Subject"
                  value={fields.subject}
                  readOnly={!editable}
                  onChange={(subject) => set({ subject })}
                />
                <EmailBuilder
                  value={fields.design}
                  subject={fields.subject}
                  disabled={!editable}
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
                        readOnly={!editable}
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
                        readOnly={!editable}
                        onChange={(event) => set({ html: event.target.value })}
                      />
                    </Field>
                    <Field label="Plain text">
                      <Textarea
                        name="text"
                        value={fields.text}
                        readOnly={!editable}
                        onChange={(event) => set({ text: event.target.value })}
                      />
                    </Field>
                    <Field label="Variable fallbacks (JSON)">
                      <Textarea
                        name="variables"
                        spellCheck={false}
                        className={styles.code}
                        value={fields.variables}
                        readOnly={!editable}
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
                <SectionCard
                  title="Preview"
                  action={
                    editable && (
                      <Button
                        variant="outline"
                        size="sm"
                        loading={previewing}
                        leading={<Eye size={16} aria-hidden="true" />}
                        onClick={() => void showPreview()}
                      >
                        Preview draft
                      </Button>
                    )
                  }
                >
                  <div className={styles.stack}>
                    {Boolean(previewError) && (
                      <Banner tone="red">
                        {previewError instanceof Error
                          ? previewError.message
                          : String(previewError)}
                      </Banner>
                    )}
                    <p className={styles.subject}>{preview?.subject ?? data.subject}</p>
                    <div className={styles.paper}>
                      <SafeEmailPreview
                        html={preview?.html ?? data.html}
                        height={480}
                        scheme="light"
                      />
                    </div>
                    <p className={styles.note}>
                      {preview
                        ? 'Last requested preview. Update it after editing.'
                        : 'Showing saved content. Preview your draft to see edits.'}{' '}
                      Remote images and scripts are blocked in the preview.
                    </p>
                    <Field label="Sample variables (JSON)">
                      <Textarea
                        name="sample"
                        spellCheck={false}
                        className={styles.code}
                        value={fields.sample}
                        onChange={(event) => set({ sample: event.target.value })}
                      />
                    </Field>
                  </div>
                </SectionCard>
              </div>
            )}
          </fieldset>
        </form>
      )}
      {editable && data && fields && (
        <SaveDock
          count={draft.dirty ? Math.max(1, countChanges(initial!, fields)) : 0}
          saving={pending}
          error={error}
          label="Save new version"
          onSave={() => void save()}
          onDiscard={() => {
            draft.discard();
            setError(undefined);
            setPreview(undefined);
          }}
        />
      )}
      <StartDesign
        open={choosing}
        onOpenChange={setChoosing}
        onStart={async (start) => {
          const { startFrom } = await import('./email-builder/prepare');
          const { design, html, text, variables } = startFrom(start, fields?.subject);
          set({ design, html, text, variables: pretty(variables) });
          setPreview(undefined);
          setChoosing(false);
        }}
      />
    </PageBody>
  );
}

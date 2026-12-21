'use client';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Mail } from 'lucide-react';
import { api, useApi, pretty } from '../lib/api';
import { DraftNotice, useDrafts, useEditorDraft } from './drafts';
import builderStyles from './email-builder/email-builder.module.css';
import type { SavedDesign } from './email-builder/design';
import { SafeEmailPreview } from './email-builder/safe-email-preview';
import { SubjectField } from './email-builder/subject-field';
import { PageHeader, Button, Modal, Field, ErrorBox, DataTable, Loading } from './ui';
export { SafeEmailPreview };
const EmailBuilder = dynamic(() => import('./email-builder/email-builder'), {
  ssr: false,
  loading: () => <Loading />,
});
const StarterPicker = dynamic(() => import('./email-builder/starter-picker'), {
  ssr: false,
  loading: () => <Loading />,
});
const htmlStarter = {
  subject: 'Hello {{first_name}}',
  html: '<h1>Hello {{first_name}}</h1><p>Your update goes here.</p><a href="{{{FLARE_UNSUBSCRIBE_URL}}}">Manage preferences</a>',
};
const identifierFrom = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+|-+$/g, '')
    .slice(0, 100);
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
export function TemplatesPage({ id, editable }: { id?: string; editable: boolean }) {
  const client = useQueryClient();
  const query = useApi<Template[]>('templates'),
    [creating, setCreating] = useState(false),
    [name, setName] = useState(''),
    [identifier, setIdentifier] = useState<string>(),
    [start, setStart] = useState('announcement'),
    [error, setError] = useState<unknown>(),
    [busy, setBusy] = useState(false);
  const router = useRouter();
  if (id) return <TemplateEditor key={id} id={id} editable={editable} />;
  return (
    <>
      <PageHeader
        title="Templates"
        description="Reusable emails you design once and send again. Every save keeps the earlier version."
        actions={
          <Button className="primary" disabled={!editable} onClick={() => setCreating(true)}>
            <Plus size={15} />
            Create template
          </Button>
        }
      />
      <ErrorBox error={error} />
      <DataTable
        searchMode="local"
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        error={query.error}
        onRetry={() => void query.refetch()}
        onRefresh={() => void query.refetch()}
        data={query.data ?? []}
        columns={[
          {
            accessorKey: 'name',
            header: 'Template',
            cell: ({ row }) => (
              <Link className="entity-cell" href={`/templates/${row.original.id}`}>
                <Mail size={18} />
                <span>
                  <strong>{row.original.name}</strong>
                  <small>{row.original.identifier}</small>
                </span>
              </Link>
            ),
          },
          { accessorKey: 'current_version', header: 'Version' },
        ]}
      />
      <Modal
        wide
        pending={busy}
        open={creating}
        onOpenChange={setCreating}
        title="Create email template"
        description="Pick a starting point. You can change everything afterwards."
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(undefined);
            try {
              let design: SavedDesign | null = null;
              let content: Record<string, unknown> = htmlStarter;
              if (start !== 'html') {
                const { startFrom } = await import('./email-builder/prepare');
                ({ design, ...content } = startFrom(start));
              }
              const created = await api<{ id: string }>('templates', 'POST', {
                name,
                identifier: identifier ?? identifierFrom(name),
                content,
                design,
              });
              await client.invalidateQueries({ queryKey: ['api', 'templates'] });
              router.push(`/templates/${created.id}`);
            } catch (error) {
              setError(error);
            } finally {
              setBusy(false);
            }
          }}
        >
          <StarterPicker value={start} onChange={setStart} html />
          <Field label="Template name">
            <input
              name="name"
              required
              maxLength={120}
              value={name}
              placeholder="Monthly update"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field
            label="Template identifier"
            hint="Filled in for you. Developers use it to find this template."
          >
            <input
              name="identifier"
              required
              pattern="[a-z][a-z0-9_\-]{1,99}"
              title="Small letters, numbers, - and _, starting with a letter"
              value={identifier ?? identifierFrom(name)}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="monthly-update"
            />
          </Field>
          <ErrorBox error={error} />
          <div className="dialog-actions">
            <Button className="primary" disabled={busy}>
              {busy ? 'Creating…' : 'Create template'}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
function TemplateEditor({ id, editable }: { id: string; editable: boolean }) {
  const client = useQueryClient();
  const drafts = useDrafts();
  const { confirmNavigation } = drafts;
  const mounted = useRef(false);
  const [version, setVersion] = useState(''),
    query = useApi<Template>(`templates/${id}${version ? `?version=${version}` : ''}`),
    [error, setError] = useState<unknown>(),
    [preview, setPreview] = useState<{ subject: string; html: string }>(),
    [choosing, setChoosing] = useState(false),
    [start, setStart] = useState('announcement'),
    [busy, setBusy] = useState(false);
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
  const initial = data
    ? {
        subject: data.subject,
        html: data.html,
        text: data.text_body ?? '',
        variables: pretty(data.variables),
        sample: pretty({
          first_name: 'Alex',
          FLARE_UNSUBSCRIBE_URL: 'https://example.test/preferences',
        }),
        design: data.design ?? null,
      }
    : undefined;
  const draft = useEditorDraft(`template:${id}:${version || 'latest'}`, initial, query.isError);
  const fields = draft.value;
  const pending = busy || draft.pending;
  if (query.isPending) return <Loading />;
  return (
    <>
      <Link className="back-link" href="/templates">
        ← Templates
      </Link>
      <PageHeader
        title={data?.name ?? 'Template'}
        description={`Version ${data?.version ?? '—'} · ${data?.identifier ?? ''}`}
        actions={
          <select
            aria-label="Template version"
            value={version}
            disabled={pending}
            onChange={(e) => {
              if (!confirmNavigation()) return;
              const next = e.target.value;
              setVersion(next);
              setPreview(undefined);
              setError(undefined);
              const url = new URL(location.href);
              if (next) url.searchParams.set('version', next);
              else url.searchParams.delete('version');
              history.pushState(null, '', url);
            }}
          >
            <option value="">Latest version</option>
            {data?.versions.map((v) => (
              <option key={v.version} value={v.version}>
                Version {v.version}
              </option>
            ))}
          </select>
        }
      />
      <ErrorBox error={error || query.error} />
      <DraftNotice
        dirty={draft.dirty}
        pending={pending}
        onDiscard={() => {
          draft.discard();
          setPreview(undefined);
        }}
      />
      {data && fields && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const intent = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
            const submittedLocation = location.href;
            const submittedGeneration = drafts.generation();
            const ownsCurrentEditor = () =>
              mounted.current &&
              location.href === submittedLocation &&
              drafts.generation() === submittedGeneration;
            setBusy(true);
            const finish = draft.startSaving();
            setError(undefined);
            try {
              const content = fields.design
                ? {
                    subject: fields.subject,
                    ...(await import('./email-builder/prepare')).renderSaved(
                      fields.design,
                      fields.subject,
                    ),
                  }
                : {
                    subject: fields.subject,
                    html: fields.html,
                    text: fields.text || undefined,
                    variables: JSON.parse(fields.variables),
                  };
              if (intent === 'preview') {
                const result = await api<{ subject: string; html: string }>(
                  'template-preview',
                  'POST',
                  {
                    content,
                    variables: JSON.parse(fields.sample),
                  },
                );
                if (ownsCurrentEditor()) setPreview(result);
              } else {
                await api(`templates/${id}/versions`, 'POST', {
                  ...content,
                  design: fields.design,
                });
                if (drafts.generation() === submittedGeneration)
                  await client.invalidateQueries({
                    predicate: (item) =>
                      item.queryKey[0] === 'api' &&
                      String(item.queryKey[1]).startsWith('templates'),
                  });
                // A version save creates a new version; it never changes the
                // immutable historical version whose draft was submitted.
                draft.saved(fields, version ? initial! : fields);
                if (ownsCurrentEditor()) {
                  setVersion('');
                  setPreview(undefined);
                  const url = new URL(submittedLocation);
                  url.searchParams.delete('version');
                  history.replaceState(null, '', url);
                }
              }
            } catch (error) {
              if (ownsCurrentEditor()) setError(error);
            } finally {
              finish();
              if (mounted.current) setBusy(false);
            }
          }}
        >
          <fieldset className="form-fields" disabled={pending}>
            {fields.design ? (
              <div className="stack" inert={pending}>
                <SubjectField
                  label="Subject"
                  value={fields.subject}
                  readOnly={!editable}
                  onChange={(subject) => draft.setValue((current) => ({ ...current, subject }))}
                />
                <EmailBuilder
                  value={fields.design}
                  subject={fields.subject}
                  disabled={!editable}
                  onChange={(design, rendered) =>
                    draft.setValue((current) => ({
                      ...current,
                      design,
                      html: rendered.html,
                      text: rendered.text,
                      variables: pretty(rendered.variables),
                    }))
                  }
                  onUseHtml={(rendered) =>
                    draft.setValue((current) => ({
                      ...current,
                      design: null,
                      ...(rendered && { ...rendered, variables: pretty(rendered.variables) }),
                    }))
                  }
                />
                <div className={builderStyles.save}>
                  <Button
                    name="intent"
                    value="save"
                    className="primary"
                    disabled={pending || !editable}
                  >
                    {busy ? 'Saving…' : 'Save new version'}
                  </Button>
                  {!editable && (
                    <span className="small muted">
                      You can look at this email but not change it.
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="detail-grid">
                <section className="panel">
                  <Field label="Subject">
                    <input
                      name="subject"
                      value={fields.subject}
                      onChange={(e) =>
                        draft.setValue((current) => ({ ...current, subject: e.target.value }))
                      }
                      readOnly={!editable}
                    />
                  </Field>
                  <Field label="HTML">
                    <textarea
                      name="html"
                      className="mono template-code"
                      value={fields.html}
                      onChange={(e) =>
                        draft.setValue((current) => ({ ...current, html: e.target.value }))
                      }
                      readOnly={!editable}
                    />
                  </Field>
                  <Field label="Plain text">
                    <textarea
                      name="text"
                      rows={3}
                      value={fields.text}
                      onChange={(e) =>
                        draft.setValue((current) => ({ ...current, text: e.target.value }))
                      }
                      readOnly={!editable}
                    />
                  </Field>
                  <Field label="Variable fallbacks (JSON)">
                    <textarea
                      name="variables"
                      className="mono"
                      rows={3}
                      value={fields.variables}
                      onChange={(e) =>
                        draft.setValue((current) => ({ ...current, variables: e.target.value }))
                      }
                      readOnly={!editable}
                    />
                  </Field>
                  <p className="small muted">
                    Use {'{{first_name}}'} or {'{{payload.name}}'} in workflow templates. Broadcasts
                    require {'{{{FLARE_UNSUBSCRIBE_URL}}}'}.
                  </p>
                  <div className="actions">
                    <Button name="intent" value="preview" disabled={pending || !editable}>
                      Preview draft
                    </Button>
                    <Button
                      name="intent"
                      value="save"
                      className="primary"
                      disabled={pending || !editable}
                    >
                      Save new version
                    </Button>
                    <Button type="button" disabled={!editable} onClick={() => setChoosing(true)}>
                      Use the visual editor
                    </Button>
                  </div>
                </section>
                <section className="panel">
                  <h2>Preview</h2>
                  <Field label="Sample variables (JSON)">
                    <textarea
                      name="sample"
                      className="mono"
                      rows={4}
                      value={fields.sample}
                      onChange={(e) =>
                        draft.setValue((current) => ({ ...current, sample: e.target.value }))
                      }
                    />
                  </Field>
                  <h3>{preview?.subject ?? data.subject}</h3>
                  <SafeEmailPreview html={preview?.html ?? data.html} />
                  <p className="small muted">
                    {preview
                      ? 'Last requested preview. Update it after editing.'
                      : 'Showing saved content. Preview your draft to see edits.'}{' '}
                    Remote images and scripts are blocked in the preview.
                  </p>
                </section>
              </div>
            )}
          </fieldset>
        </form>
      )}
      <Modal
        wide
        open={choosing}
        onOpenChange={setChoosing}
        title="Start a visual design?"
        description="The new design replaces the HTML and text on this page. Nothing is saved until you save a new version."
      >
        <StarterPicker value={start} onChange={setStart} />
        <div className="dialog-actions">
          <Button type="button" onClick={() => setChoosing(false)}>
            Keep the HTML
          </Button>
          <Button
            type="button"
            className="primary"
            onClick={async () => {
              const { startFrom } = await import('./email-builder/prepare');
              const next = startFrom(start, fields?.subject);
              draft.setValue((current) => ({
                ...current,
                design: next.design,
                html: next.html,
                text: next.text,
                variables: pretty(next.variables),
              }));
              setPreview(undefined);
              setChoosing(false);
            }}
          >
            Start designing
          </Button>
        </div>
      </Modal>
    </>
  );
}

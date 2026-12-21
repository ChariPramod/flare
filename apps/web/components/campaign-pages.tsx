'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Send, Pencil, Eye, Copy, Trash2 } from 'lucide-react';
import { api, useApi, date, type Session } from '../lib/api';
import {
  campaignStatus,
  firstSubject,
  percent,
  readAbTest,
  saveAbTest,
  testGroups,
  versionVariables,
  waitSeconds,
  type AbDraft,
  type BasicStats,
  type Counts,
  type MainEmail,
  type SavedAbTest,
} from '../lib/campaign-report';
import { AbTestFields, useAbTests } from './campaign-ab';
import { CampaignPreflight } from './campaign-preflight';
import { CampaignReport, DeliveryNotice, useTestModeText } from './campaign-report';
import { DraftNotice, useEditorDraft, useDrafts } from './drafts';
import {
  PageHeader,
  Button,
  Modal,
  Field,
  ErrorBox,
  DataTable,
  Badge,
  Loading,
  ConfirmButton,
} from './ui';
import type { ContactList } from './contact-import';
import styles from './campaign-import.module.css';
import report from './campaign-report.module.css';
import {
  CampaignEmailEditor,
  PreviewRecipient,
  CampaignPreviewPanel,
  type CampaignEmail,
  type CampaignPreview,
  type PreviewContact,
} from './campaign-studio';
import { fillFields } from './email-builder/render';

type Named = { id: string; name: string };
type Template = Named & { current_version: number; identifier: string };
type Content = {
  subject: string;
  html: string;
  text_body?: string | null;
  variables: Record<string, unknown>;
  design?: CampaignEmail['design'];
};
type Broadcast = Partial<SavedAbTest> & {
  id: string;
  name: string;
  sender: string;
  template_id: string;
  template_version: number;
  list_id?: string | null;
  segment_id: string | null;
  topic_id: string | null;
  rate_per_second: number;
  updated_at?: string;
  status: string;
  scheduled_at: string | null;
  finished_at?: string | null;
  decide_at?: string | null;
  winner?: number | null;
  error: string | null;
  design?: CampaignEmail['design'];
  results?: Counts | null;
  stats: BasicStats;
};
type AudiencePreview = {
  total: number;
  eligible: number;
  snapshot: boolean;
  excluded: { unsubscribed: number; suppressed: number; topic_opt_out: number; deleted?: number };
  sample: { id: string; email: string; first_name: string; last_name: string }[];
};
type CampaignDraft = {
  name: string;
  sender: string;
  audience: 'all' | 'list' | 'segment';
  list_id: string;
  segment_id: string;
  topic_id: string;
  rate_per_second: number;
  mode: 'template' | 'compose';
  composed: boolean;
  template_id: string;
  template_version: number;
  subject: string;
  html: string;
  text: string;
  variables: Record<string, unknown>;
  design: CampaignEmail['design'];
  ab?: AbDraft;
  updated_at?: string;
  request?: { body: string; key: string };
};
function initialDraft(
  production: boolean,
  broadcast?: Broadcast,
  list = '',
  content?: Content,
): CampaignDraft {
  const ab = broadcast && readAbTest(broadcast, content?.variables);
  return {
    name: broadcast?.name ?? '',
    sender: broadcast?.sender ?? '',
    audience: broadcast?.list_id || list ? 'list' : broadcast?.segment_id ? 'segment' : 'all',
    list_id: broadcast?.list_id ?? list,
    segment_id: broadcast?.segment_id ?? '',
    topic_id: broadcast?.topic_id ?? '',
    rate_per_second: broadcast?.rate_per_second ?? 10,
    mode: content || (!broadcast && !production) ? 'compose' : 'template',
    composed: Boolean(content) || (!broadcast && !production),
    template_id: broadcast?.template_id ?? '',
    template_version: broadcast?.template_version ?? 1,
    subject: content?.subject ?? '',
    html: content?.html ?? '',
    text: content?.text_body ?? '',
    variables: content?.variables ?? {},
    design: (content && broadcast?.design) || null,
    ...(ab ? { ab } : {}),
  };
}
const rate = (row: Broadcast, key: 'opened' | 'clicked') =>
  row.results?.sent ? percent(row.results[key], row.results.delivered) : '—';

export function BroadcastsPage({ id, writable }: { id?: string; writable: boolean }) {
  const query = useApi<Broadcast[]>('broadcasts', 10000);
  const [creating, setCreating] = useState(false);
  const [listId, setListId] = useState('');
  const router = useRouter();
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    setListId(params.get('list_id') ?? '');
    if (writable && params.get('create') === '1') setCreating(true);
  }, [id, writable]);
  if (id) return <BroadcastDetail id={id} writable={writable} />;
  const uncounted = query.data?.some((row) => row.status !== 'draft' && !row.results);
  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Plan email campaigns, choose exactly who receives them, and send when you are ready."
        actions={
          <Button className="primary" disabled={!writable} onClick={() => setCreating(true)}>
            <Plus size={15} /> Create campaign
          </Button>
        }
      />
      <DeliveryNotice />
      <div className={styles.note}>
        Start with an imported contact list or an audience segment. Campaigns stay as drafts until
        you explicitly send or schedule them.
      </div>
      <DataTable
        label="Campaigns"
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
            header: 'Campaign',
            cell: ({ row }) => (
              <Link className="strong" href={`/broadcasts/${row.original.id}`}>
                {row.original.name}
              </Link>
            ),
          },
          {
            accessorKey: 'status',
            header: 'Status',
            cell: ({ row }) => {
              const status = campaignStatus(row.original);
              return <Badge tone={status.tone}>{status.label}</Badge>;
            },
          },
          {
            id: 'sent',
            header: 'Date',
            accessorFn: (row) => row.finished_at ?? row.scheduled_at ?? '',
            cell: ({ getValue }) => date(getValue()),
          },
          {
            id: 'recipients',
            header: 'Recipients',
            accessorFn: (row) => row.results?.recipients ?? 0,
            cell: ({ row }) => row.original.results?.recipients.toLocaleString() ?? '—',
          },
          {
            id: 'delivered',
            header: 'Delivered',
            accessorFn: (row) => row.results?.delivered ?? 0,
            cell: ({ row: { original } }) =>
              original.results?.sent
                ? percent(original.results.delivered, original.results.sent)
                : '—',
          },
          {
            id: 'opened',
            header: 'Opened (estimate)',
            accessorFn: (row) => row.results?.opened ?? 0,
            cell: ({ row }) => rate(row.original, 'opened'),
          },
          {
            id: 'clicked',
            header: 'Clicked',
            accessorFn: (row) => row.results?.clicked ?? 0,
            cell: ({ row }) => rate(row.original, 'clicked'),
          },
        ]}
      />
      {uncounted && (
        <p className="small muted">
          Numbers are shown for your latest campaigns. Open an older one to see its results.
        </p>
      )}
      {creating && (
        <CampaignComposer
          listId={listId}
          close={() => {
            setCreating(false);
            const url = new URL(location.href);
            url.searchParams.delete('create');
            history.replaceState(null, '', url);
          }}
          complete={(id) => {
            setCreating(false);
            router.push(`/broadcasts/${id}`);
          }}
        />
      )}
    </>
  );
}

function CampaignComposer({
  broadcast,
  copyFrom,
  listId = '',
  close,
  complete,
}: {
  broadcast?: Broadcast;
  copyFrom?: Broadcast;
  listId?: string;
  close: () => void;
  complete: (id: string) => void;
}) {
  const session = useApi<Session>('session');
  const templates = useApi<Template[]>('templates');
  const source = broadcast ?? copyFrom;
  const production = session.data?.principal.production;
  const owned = Boolean(
    source &&
    production === false &&
    (source.design ||
      templates.data?.find((item) => item.id === source.template_id)?.identifier ===
        `campaign-${source.id}` ||
      (templates.data && !templates.data.some((item) => item.id === source.template_id))),
  );
  const [content, setContent] = useState<Content>();
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  const path = owned ? `templates/${source!.template_id}?version=${source!.template_version}` : '';
  useEffect(() => {
    if (!path) return;
    let current = true;
    setError(undefined);
    api<Content>(path).then(
      (value) => current && setContent(value),
      (error) => current && setError(error),
    );
    return () => {
      current = false;
    };
  }, [path, attempt]);
  const settled = !source || production || !templates.isPending;
  const failure = session.error || error;
  if (!session.data || !settled || (owned && !content))
    return (
      <Modal open onOpenChange={(open) => !open && close()} title="Campaign editor">
        <ErrorBox error={failure} />
        {failure ? (
          <Button
            onClick={() => {
              if (session.error) void session.refetch();
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </Button>
        ) : (
          <Loading />
        )}
      </Modal>
    );
  return (
    <CampaignForm
      production={session.data.principal.production}
      broadcast={broadcast}
      copyFrom={copyFrom}
      content={content}
      listId={listId}
      close={close}
      complete={complete}
    />
  );
}
function CampaignForm({
  production,
  broadcast,
  copyFrom,
  content: savedContent,
  listId,
  close,
  complete,
}: {
  production: boolean;
  broadcast?: Broadcast;
  copyFrom?: Broadcast;
  content?: Content;
  listId: string;
  close: () => void;
  complete: (id: string) => void;
}) {
  const client = useQueryClient();
  const drafts = useDrafts();
  const templates = useApi<Template[]>('templates');
  const lists = useApi<ContactList[]>('contact-lists');
  const segments = useApi<Named[]>('audience-segments');
  const topics = useApi<Named[]>('audience-topics');
  const initial = initialDraft(production, broadcast ?? copyFrom, listId, savedContent);
  if (broadcast) initial.updated_at = broadcast.updated_at;
  if (copyFrom) initial.name = `${copyFrom.name.slice(0, 111)} — copy`;
  const draft = useEditorDraft<CampaignDraft>(
    `campaign:${broadcast?.id ?? (copyFrom ? `copy:${copyFrom.id}` : `new:${listId || 'all'}`)}`,
    initial,
  );
  const value = draft.value!;
  const [error, setError] = useState<unknown>();
  const [preview, setPreview] = useState<CampaignPreview>();
  const [previewContact, setPreviewContact] = useState<PreviewContact>();
  const [previewBusy, setPreviewBusy] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);
  const pending = useRef(false);
  const previewGeneration = useRef(0);
  useEffect(
    () => () => {
      previewGeneration.current++;
    },
    [],
  );
  const busy = draft.pending || previewBusy || copyBusy;
  const update = (change: Partial<CampaignDraft>) => {
    previewGeneration.current++;
    setPreview(undefined);
    if ('audience' in change || 'list_id' in change || 'segment_id' in change)
      setPreviewContact(undefined);
    draft.setValue({ ...value, ...change });
  };
  const sameSource =
    value.mode === initial.mode &&
    (value.mode === 'compose' ||
      (value.template_id === initial.template_id &&
        value.template_version === initial.template_version));
  const mainEmail = (subject: string): MainEmail => ({
    subject,
    subjectChanged: !sameSource || value.subject !== initial.subject,
    bodyChanged: !sameSource || value.html !== initial.html || value.text !== initial.text,
  });
  const optionsError = templates.error || lists.error || segments.error || topics.error;
  async function compose() {
    if (production || busy || value.mode === 'compose') return;
    if (value.composed || (!broadcast && !copyFrom) || !value.template_id) {
      update({ mode: 'compose', composed: true });
      return;
    }
    setCopyBusy(true);
    setError(undefined);
    try {
      const content = await api<Content>(
        `templates/${value.template_id}?version=${value.template_version}`,
      );
      update({
        mode: 'compose',
        composed: true,
        subject: content.subject,
        html: content.html,
        text: content.text_body ?? '',
        variables: content.variables ?? {},
        design: content.design ?? null,
      });
    } catch (error) {
      setError(error);
    } finally {
      setCopyBusy(false);
    }
  }
  async function showPreview() {
    if (busy || pending.current) return;
    const generation = ++previewGeneration.current;
    const scope = drafts.generation();
    const current = () => generation === previewGeneration.current && scope === drafts.generation();
    setPreview(undefined);
    setPreviewBusy(true);
    setError(undefined);
    try {
      const template =
        value.mode === 'compose'
          ? undefined
          : await api<Content>(`templates/${value.template_id}?version=${value.template_version}`);
      if (!current()) return;
      const content = template
        ? {
            subject: template.subject,
            html: template.html,
            ...(template.text_body != null ? { text: template.text_body } : {}),
            variables: template.variables ?? {},
          }
        : {
            subject: value.subject,
            html: value.html,
            text: value.text,
            variables: value.variables,
          };
      const result = await api<CampaignPreview>('template-preview', 'POST', {
        content,
        ...(previewContact
          ? { contact_id: previewContact.id }
          : {
              variables: {
                first_name: 'Alex',
                last_name: 'Morgan',
                email: 'alex@example.test',
                FLARE_UNSUBSCRIBE_URL: 'https://example.test/preferences/preview',
              },
            }),
      });
      if (current()) setPreview(result);
    } catch (error) {
      if (current()) setError(error);
    } finally {
      if (current()) setPreviewBusy(false);
    }
  }
  const audienceQuery =
    value.audience === 'list' && value.list_id
      ? `&list_id=${encodeURIComponent(value.list_id)}`
      : value.audience === 'segment' && value.segment_id
        ? `&segment_id=${encodeURIComponent(value.segment_id)}`
        : '';
  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      pending={busy}
      title={
        broadcast ? 'Edit campaign draft' : copyFrom ? 'Duplicate campaign' : 'Create campaign'
      }
      description="Choose your audience and email content. Saving a draft never sends email."
      wide
    >
      {copyFrom && (
        <p className={styles.note}>
          A new draft using the original content and audience selection. Schedule, progress and
          delivery history are not copied. Review current audience membership before sending.
        </p>
      )}
      <form
        className={styles.flow}
        onSubmit={async (event) => {
          event.preventDefault();
          if (pending.current || busy) return;
          if (value.mode === 'compose' && !(value.subject.trim() && value.html.trim())) {
            setError('Write your email first: it needs a subject and content.');
            return;
          }
          const wait = value.ab ? waitSeconds(value.ab) : 60;
          if (wait < 60 || wait > 2_592_000) {
            setError('Choose an A/B test wait between 1 minute and 30 days.');
            return;
          }
          pending.current = true;
          setError(undefined);
          const generation = drafts.generation();
          let subject = value.subject;
          let variables = value.variables;
          if (value.ab) {
            try {
              if (value.mode === 'template')
                subject = (
                  await api<Content>(
                    `templates/${value.template_id}?version=${value.template_version}`,
                  )
                ).subject;
              else {
                const { renderSaved } = await import('./email-builder/prepare');
                variables = versionVariables(
                  value.ab,
                  {
                    subject: firstSubject(value.ab, mainEmail(subject)),
                    design: value.design,
                    variables,
                  },
                  renderSaved,
                );
              }
            } catch (error) {
              pending.current = false;
              setError(error);
              return;
            }
            if (drafts.generation() !== generation) return;
          }
          const main = mainEmail(subject);
          const sameTest =
            broadcast &&
            !main.subjectChanged &&
            !main.bodyChanged &&
            JSON.stringify(value.ab) === JSON.stringify(initial.ab);
          const body = {
            name: value.name.trim(),
            sender: value.sender.trim(),
            list_id: value.audience === 'list' ? value.list_id : null,
            segment_id: value.audience === 'segment' ? value.segment_id : null,
            topic_id: value.topic_id || null,
            rate_per_second: value.rate_per_second,
            ...(sameTest ? {} : saveAbTest(value.ab, main)),
            ...(broadcast ? { updated_at: value.updated_at } : {}),
            ...(value.mode === 'compose'
              ? {
                  content: {
                    subject: value.subject,
                    html: value.html,
                    text: value.text,
                    variables,
                  },
                  design: value.design,
                }
              : { template_id: value.template_id, template_version: value.template_version }),
          };
          const serialized = JSON.stringify(body);
          const request =
            value.request?.body === serialized
              ? value.request
              : { body: serialized, key: crypto.randomUUID() };
          const submitted = broadcast ? value : { ...value, request };
          if (!broadcast) draft.setValue(submitted);
          const finish = draft.startSaving();
          void api<{ id: string; updated_at?: string }>(
            broadcast ? `broadcasts/${broadcast.id}` : 'broadcasts',
            broadcast ? 'PATCH' : 'POST',
            body,
            broadcast ? undefined : request.key,
          )
            .then((saved) => {
              if (drafts.generation() !== generation) return;
              draft.saved(
                submitted,
                broadcast ? { ...submitted, updated_at: saved.updated_at } : initial,
              );
              void client.invalidateQueries({ queryKey: ['api'] });
              complete(saved.id);
            }, setError)
            .finally(() => {
              finish();
              pending.current = false;
            });
        }}
      >
        <DraftNotice
          dirty={draft.dirty}
          pending={busy}
          onDiscard={() => {
            draft.discard();
            previewGeneration.current++;
            setPreviewContact(undefined);
            setPreview(undefined);
          }}
        />
        <fieldset disabled={busy} className={styles.flow}>
          <section>
            <h3 className={styles.stepTitle}>
              <span>1</span> Campaign details
            </h3>
            <div className={styles.columns}>
              <Field label="Campaign name">
                <input
                  required
                  maxLength={120}
                  value={value.name}
                  onChange={(event) => update({ name: event.target.value })}
                  placeholder="October product update"
                />
              </Field>
              <Field label="From address" hint="Use a verified sender domain for this environment.">
                <input
                  type="email"
                  required
                  maxLength={998}
                  value={value.sender}
                  onChange={(event) => update({ sender: event.target.value })}
                  placeholder="news@yourdomain.com"
                />
              </Field>
            </div>
          </section>
          <section>
            <h3 className={styles.stepTitle}>
              <span>2</span> Choose recipients
            </h3>
            <div className={styles.columns}>
              <Field label="Audience type">
                <select
                  value={value.audience}
                  onChange={(event) =>
                    update({ audience: event.target.value as CampaignDraft['audience'] })
                  }
                >
                  <option value="list">Contact list</option>
                  <option value="segment">Audience segment</option>
                  <option value="all">All contacts</option>
                </select>
              </Field>
              {value.audience === 'list' && (
                <Field label="Target contact list">
                  <select
                    required
                    value={value.list_id}
                    onChange={(event) => update({ list_id: event.target.value })}
                  >
                    <option value="">Choose a list</option>
                    {lists.data?.map((list) => (
                      <option value={list.id} key={list.id}>
                        {list.name} · {list.contact_count} contacts
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              {value.audience === 'segment' && (
                <Field label="Target segment">
                  <select
                    required
                    value={value.segment_id}
                    onChange={(event) => update({ segment_id: event.target.value })}
                  >
                    <option value="">Choose a segment</option>
                    {segments.data?.map((segment) => (
                      <option value={segment.id} key={segment.id}>
                        {segment.name}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <Field
                label="Audience topic"
                hint="Topic opt-outs are respected alongside global unsubscribes."
              >
                <select
                  value={value.topic_id}
                  onChange={(event) => update({ topic_id: event.target.value })}
                >
                  <option value="">No topic</option>
                  {topics.data?.map((topic) => (
                    <option value={topic.id} key={topic.id}>
                      {topic.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                label="Messages per second"
                hint="Sending approval and organization limits still apply."
              >
                <input
                  type="number"
                  required
                  min={1}
                  max={50}
                  value={value.rate_per_second}
                  onChange={(event) => update({ rate_per_second: Number(event.target.value) })}
                />
              </Field>
            </div>
            <p className="small muted">
              Save the draft to see eligible recipients and exclusions before scheduling.
            </p>
          </section>
          <section className={styles.content}>
            <h3 className={styles.stepTitle}>
              <span>3</span> Create your email
            </h3>
            <div className="section-tabs" role="group" aria-label="Campaign content source">
              <Button
                type="button"
                className={value.mode === 'compose' ? 'active' : ''}
                disabled={production}
                onClick={() => void compose()}
              >
                Write email
              </Button>
              <Button
                type="button"
                className={value.mode === 'template' ? 'active' : ''}
                onClick={() => update({ mode: 'template' })}
              >
                Use saved template
              </Button>
            </div>
            {production && (
              <p className="small muted">
                Compose content in Development and publish it. Production campaigns use published
                templates.
              </p>
            )}
            {value.mode === 'compose' ? (
              <>
                <CampaignEmailEditor
                  value={{
                    subject: value.subject,
                    html: value.html,
                    text: value.text,
                    variables: value.variables,
                    design: value.design,
                  }}
                  onChange={update}
                />
              </>
            ) : (
              <Field
                label="Email template"
                hint="The selected version is pinned when you save this campaign."
              >
                <select
                  required
                  value={value.template_id}
                  onChange={(event) => {
                    const template = templates.data?.find((item) => item.id === event.target.value);
                    update({
                      template_id: event.target.value,
                      template_version: template?.current_version ?? 1,
                    });
                  }}
                >
                  <option value="">Select a template</option>
                  {templates.data?.map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name} · v
                      {template.id === value.template_id
                        ? value.template_version
                        : template.current_version}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <PreviewRecipient
              key={`${value.audience}/${value.list_id}/${value.segment_id}`}
              selected={previewContact}
              onSelect={(contact) => {
                previewGeneration.current++;
                setPreviewContact(contact);
                setPreview(undefined);
              }}
              audienceQuery={audienceQuery}
            />
            <div>
              <Button
                type="button"
                disabled={
                  busy ||
                  (value.mode === 'template' ? !value.template_id : !value.subject || !value.html)
                }
                onClick={() => void showPreview()}
              >
                <Eye size={15} />
                {previewBusy ? 'Loading preview…' : 'Preview email'}
              </Button>
            </div>
            {preview && <CampaignPreviewPanel preview={preview} recipient={previewContact} />}
          </section>
          <AbTestFields
            value={value.ab}
            onChange={(ab) => {
              const { ab: _previous, ...rest } = value;
              draft.setValue(ab ? { ...rest, ab } : rest);
            }}
            templates={value.mode === 'compose' ? templates.data : undefined}
            mainSubject={
              value.mode === 'compose' || (value.ab?.first && sameSource)
                ? value.ab
                  ? firstSubject(value.ab, mainEmail(value.subject))
                  : value.subject
                : undefined
            }
          />
        </fieldset>
        <ErrorBox error={error || optionsError} />
        {optionsError && (
          <Button
            type="button"
            onClick={() => {
              void templates.refetch();
              void lists.refetch();
              void segments.refetch();
              void topics.refetch();
            }}
          >
            Retry campaign options
          </Button>
        )}
        <div className={`dialog-actions ${styles.footer}`}>
          <span className="small muted">No email is sent until you confirm delivery.</span>
          <Button type="submit" className="primary" disabled={busy || !!optionsError}>
            {draft.pending ? 'Saving campaign…' : 'Save campaign draft'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

const samplePerson = {
  first_name: 'Alex',
  last_name: 'Morgan',
  email: 'alex@example.test',
  FLARE_UNSUBSCRIBE_URL: 'https://example.test/preferences/preview',
};
function CampaignEmailView({ campaign, close }: { campaign: Broadcast; close: () => void }) {
  const query = useApi<Content>(
    `templates/${campaign.template_id}?version=${campaign.template_version}`,
  );
  const [shown, setShown] = useState(0);
  const versions = campaign.variants ?? [];
  const version = versions[shown];
  const body = version?.html
    ? { html: version.html, text: version.text }
    : { html: query.data?.html ?? '', text: query.data?.text_body };
  const values = {
    ...Object.fromEntries(
      Object.entries(query.data?.variables ?? {}).map(([name, value]) => [
        name,
        String(value ?? ''),
      ]),
    ),
    ...samplePerson,
  };
  return (
    <Modal
      open
      wide
      onOpenChange={(open) => !open && close()}
      title="Campaign email"
      description={
        campaign.status === 'draft'
          ? 'This is the saved email. Close this and choose Edit draft to change it.'
          : 'This is the email of this campaign. It can no longer be changed.'
      }
    >
      <ErrorBox error={query.error} />
      {query.isPending && <Loading />}
      {versions.length > 0 && (
        <Field label="Version">
          <select value={shown} onChange={(event) => setShown(Number(event.target.value))}>
            {versions.map((item, index) => (
              <option key={item.name} value={index}>
                {item.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {query.data && (
        <CampaignPreviewPanel
          preview={{
            subject: fillFields(version?.subject ?? query.data.subject, values, false),
            html: fillFields(body.html, values, true),
            text: body.text ? fillFields(body.text, values, false) : null,
          }}
        />
      )}
    </Modal>
  );
}

function BroadcastDetail({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<Broadcast>(`broadcasts/${id}`, 3000);
  const audience = useApi<AudiencePreview>(`broadcasts/${id}/audience-preview`, 10000);
  const [editing, setEditing] = useState<Broadcast>();
  const [viewing, setViewing] = useState(false);
  const [copying, setCopying] = useState(false);
  const router = useRouter();
  const [error, setError] = useState<unknown>();
  const [scheduled, setScheduled] = useState('');
  const [mode, setMode] = useState<'now' | 'later'>('now');
  const [success, setSuccess] = useState('');
  const client = useQueryClient();
  const testMode = useTestModeText();
  const removable = useAbTests();
  const b = query.data;
  if (query.isPending) return <Loading />;
  const scheduledDate = scheduled ? new Date(scheduled) : undefined;
  const invalidSchedule =
    mode === 'later' &&
    (!scheduledDate ||
      !Number.isFinite(scheduledDate.getTime()) ||
      scheduledDate.getTime() <= Date.now());
  const status = b ? campaignStatus(b) : undefined;
  const upcoming = b ? ['draft', 'scheduled'].includes(b.status) : false;
  const versions = b?.variants?.length ?? 0;
  const groups =
    versions && b?.test_percent
      ? testGroups(audience.data?.eligible ?? 0, b.test_percent, versions)
      : undefined;
  const excluded = audience.data ? audience.data.total - audience.data.eligible : 0;
  return (
    <>
      <Link className="back-link" href="/broadcasts">
        ← Campaigns
      </Link>
      <PageHeader
        title={b?.name ?? 'Campaign'}
        description={b ? `From ${b.sender}` : 'Campaign unavailable'}
        actions={
          b && writable ? (
            <div className={report.actions}>
              <Button onClick={() => setCopying(true)}>
                <Copy size={15} /> Duplicate as draft
              </Button>
              {b.status === 'draft' && (
                <Button onClick={() => setEditing(b)}>
                  <Pencil size={15} /> Edit draft
                </Button>
              )}
              {b.status === 'draft' && removable && (
                <ConfirmButton
                  title="Delete this draft?"
                  description="The draft is removed for good. No email has been sent from it."
                  onConfirm={async () => {
                    await api(`platform/broadcasts/${id}`, 'DELETE');
                    router.push('/broadcasts');
                    void client.invalidateQueries({ queryKey: ['api', 'broadcasts'], exact: true });
                  }}
                >
                  <Trash2 size={15} /> Delete draft{' '}
                </ConfirmButton>
              )}{' '}
            </div>
          ) : undefined
        }
      />
      <DeliveryNotice />
      <ErrorBox error={error || query.error || b?.error} />
      {query.error && <Button onClick={() => void query.refetch()}>Retry campaign</Button>}
      {b && (
        <div className={styles.flow}>
          {success && (
            <p className={styles.note} role="status">
              {success}
            </p>
          )}
          <div className={`inline-tags ${report.facts}`}>
            <Badge tone={status!.tone}>{status!.label}</Badge>
            <span className="small muted">
              {b.status === 'draft'
                ? 'Not scheduled'
                : b.status === 'scheduled'
                  ? `Goes out ${date(b.scheduled_at)}`
                  : b.finished_at
                    ? date(b.finished_at)
                    : `Started ${date(b.scheduled_at)}`}
            </span>
            <Button className="compact" onClick={() => setViewing(true)}>
              <Eye size={14} aria-hidden="true" /> View email
            </Button>
            {b.list_id && <span className="small muted">Audience: contact list</span>}
          </div>
          {!upcoming && <CampaignReport campaign={b} />}
          {upcoming && (
            <>
              <CampaignPreflight
                key={`${id}:${b.template_version}:${b.sender}:${b.topic_id}:${b.list_id}:${b.segment_id}`}
                id={id}
                writable={writable}
              />
              <section className="panel" aria-label="Campaign audience">
                <div className="panel-heading">
                  <h2>Who gets it</h2>
                  <Button disabled={audience.isFetching} onClick={() => void audience.refetch()}>
                    {audience.isFetching ? 'Refreshing…' : 'Refresh audience'}
                  </Button>
                </div>
                <ErrorBox error={audience.error} />
                {audience.isPending && <Loading />}
                {audience.data && (
                  <>
                    <div className={styles.summary}>
                      <div className={styles.stat}>
                        <strong>{audience.data.total}</strong>
                        <span>Contacts in audience</span>
                      </div>
                      <div className={styles.stat}>
                        <strong>{audience.data.eligible}</strong>
                        <span>Will get this email</span>
                      </div>
                      <div className={styles.stat}>
                        <strong>{excluded}</strong>
                        <span>Left out</span>
                      </div>
                    </div>
                    <div className={report.details}>
                      <p className="small muted">
                        {' '}
                        {audience.data.excluded.unsubscribed} unsubscribed ·{' '}
                        {audience.data.excluded.suppressed} blocked ·{' '}
                        {audience.data.excluded.topic_opt_out} topic opt-outs ·{' '}
                        {audience.data.excluded.deleted ?? 0} deleted
                      </p>
                      <p className="small muted">
                        {audience.data.snapshot
                          ? 'This audience was fixed when you scheduled the campaign.'
                          : 'The audience is fixed at the moment you send or schedule.'}{' '}
                        People who unsubscribe before the email goes out are skipped.
                      </p>
                      {!!audience.data.sample.length && (
                        <p className="small muted">
                          For example:{' '}
                          {audience.data.sample.map((contact) => contact.email).join(', ')}{' '}
                        </p>
                      )}
                    </div>
                  </>
                )}
                {audience.error && (
                  <Button onClick={() => void audience.refetch()}>Retry audience review</Button>
                )}
              </section>
            </>
          )}
          {upcoming && groups && !!audience.data?.eligible && (
            <p className={styles.note}>
              A/B test: about {groups.tested} {groups.tested === 1 ? 'person gets' : 'people get'}{' '}
              one of {versions} versions first, and {groups.rest} get the winner.
              {groups.tested < versions &&
                ' The test group is too small for every version. Raise the test share or choose a larger audience.'}
            </p>
          )}
          {upcoming && (
            <section className="panel">
              <h2>
                {b.status === 'scheduled' ? 'Change delivery time' : 'Send when you are ready'}
              </h2>
              <div className={styles.schedule}>
                <Field label="Delivery timing">
                  <select
                    value={mode}
                    onChange={(event) => setMode(event.target.value as 'now' | 'later')}
                  >
                    <option value="now">Send now</option>
                    <option value="later">Schedule for later</option>
                  </select>
                </Field>
                {mode === 'later' && (
                  <Field
                    label="Send date and time"
                    hint={`Your local timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`}
                    error={
                      scheduled && invalidSchedule ? 'Choose a future date and time.' : undefined
                    }
                  >
                    <input
                      type="datetime-local"
                      value={scheduled}
                      onChange={(event) => setScheduled(event.target.value)}
                    />
                  </Field>
                )}
                <ConfirmButton
                  className="primary"
                  disabled={
                    !writable ||
                    !audience.data ||
                    !!audience.error ||
                    audience.isFetching ||
                    audience.data.eligible === 0 ||
                    invalidSchedule
                  }
                  title={mode === 'now' ? 'Send this campaign now?' : 'Schedule this campaign?'}
                  description={`${testMode}${audience.data?.eligible ?? 0} ${audience.data?.eligible === 1 ? 'person gets' : 'people get'} this email. ${mode === 'now' ? 'Sending starts right away.' : scheduledDate && !invalidSchedule ? `Delivery is scheduled for ${scheduledDate.toLocaleString()}.` : 'Choose a future delivery time.'} Anyone who unsubscribes before then is skipped.`}
                  onConfirm={async () => {
                    setError(undefined);
                    await api(
                      `broadcasts/${id}/schedule`,
                      'POST',
                      mode === 'later' ? { scheduled_at: new Date(scheduled).toISOString() } : {},
                    );
                    setSuccess(
                      mode === 'now'
                        ? 'Your campaign is on its way. Follow the results below.'
                        : 'Campaign scheduled. You can change the time or cancel before delivery starts.',
                    );
                    await query.refetch();
                    await audience.refetch();
                  }}
                >
                  <Send size={15} />
                  {b.status === 'scheduled'
                    ? 'Reschedule campaign'
                    : mode === 'now'
                      ? 'Review and send now'
                      : 'Review schedule'}
                </ConfirmButton>
              </div>
              {audience.data?.eligible === 0 && (
                <p className={styles.note}>
                  No eligible contacts. Edit the draft audience or review the contact preferences
                  before scheduling.
                </p>
              )}
            </section>
          )}
          {['scheduled', 'sending'].includes(b.status) && (
            <div>
              <ConfirmButton
                disabled={!writable}
                title="Cancel campaign?"
                description="Emails that have not gone out yet are stopped. Emails already on their way still arrive."
                onConfirm={async () => {
                  await api(`broadcasts/${id}/cancel`, 'POST', {});
                  setSuccess('Campaign cancelled. Emails already on their way may still arrive.');
                  await query.refetch();
                  await audience.refetch();
                }}
              >
                Cancel campaign
              </ConfirmButton>
            </div>
          )}
        </div>
      )}
      {copying && b && (
        <CampaignComposer
          copyFrom={b}
          close={() => setCopying(false)}
          complete={(newId) => {
            setCopying(false);
            router.push(`/broadcasts/${newId}`);
          }}
        />
      )}
      {viewing && b && <CampaignEmailView campaign={b} close={() => setViewing(false)} />}
      {editing && (
        <CampaignComposer
          broadcast={editing}
          close={() => setEditing(undefined)}
          complete={() => {
            setEditing(undefined);
            void query.refetch();
            void audience.refetch();
          }}
        />
      )}
    </>
  );
}

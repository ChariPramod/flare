'use client';

import { useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Eye, FileText, List, Send, Users } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { api, useApi, type Session } from '../lib/api';
import { cleanUtm } from '../lib/campaign-links';
import { firstSubject, saveAbTest, versionVariables, type MainEmail } from '../lib/campaign-report';
import type { RootCampaign } from '../lib/campaign-root';
import { abTestErrors, AbTestFields, useAbTests } from './campaign-ab';
import styles from './campaign-composer.module.css';
import {
  initialDraft,
  momentText,
  people,
  type Campaign,
  type CampaignDraft,
  type Content,
  type Delivery,
  type Named,
  type Template,
  type Timing,
} from './campaign-model';
import {
  CampaignEmailEditor,
  CampaignPreviewPanel,
  PreviewRecipient,
  type CampaignPreview,
  type PreviewContact,
} from './campaign-studio';
import { missedText } from './campaign-follow-up';
import { LinkTags } from './campaign-tags';
import type { ContactList } from './contact-import';
import { useDrafts, useEditorDraft } from './drafts';
import { Badge } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { ChoiceCard, ChoiceCards } from './ds/choice-card';
import { Combobox } from './ds/combobox';
import { DateTimeField } from './ds/date-picker';
import { localToday } from './ds/dates';
import { useDelayed } from './ds/delayed';
import { ConfirmDialog } from './ds/dialog';
import { EmptyState } from './ds/empty-state';
import type { FormError } from './ds/form-error-summary';
import { FieldRow } from './ds/form-layout';
import { NumberField } from './ds/number-field';
import { PageHeader, type PageAction } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Segment, Segmented } from './ds/segmented';
import { Select, SelectItem } from './ds/select';
import { Skeleton } from './ds/skeleton';
import { Field, Input } from './ds/text-field';
import { ReviewItem, ReviewList, Wizard, WizardDone, type WizardStep } from './ds/wizard';
import { PageTrail } from './page-trail';

export const isFuture = (day: string, time: string) =>
  Boolean(day && time) && new Date(`${day}T${time}`).getTime() > Date.now();

type ComposerProps = {
  campaign?: Campaign;
  copyFrom?: Campaign;
  listId?: string;
  close: () => void;
  complete: (id: string, delivery: Delivery) => void;
};

const words = ({ campaign, copyFrom }: Pick<ComposerProps, 'campaign' | 'copyFrom'>) =>
  campaign
    ? {
        title: 'Edit campaign draft',
        description: 'Change what you need, then save. Nothing is sent from here.',
      }
    : copyFrom
      ? {
          title: 'Duplicate campaign',
          description:
            'A new draft with the same email and audience. The schedule and the results are not copied.',
        }
      : {
          title: 'New campaign',
          description: 'Choose who gets it, write the email and pick a time. Saving never sends.',
        };

function ComposerPage({
  source,
  children,
  actions,
  status,
  ...kind
}: Pick<ComposerProps, 'campaign' | 'copyFrom'> & {
  source?: Campaign;
  actions?: PageAction[];
  status?: ReactNode;
  children: ReactNode;
}) {
  const { title, description } = words(kind);
  return (
    <PageBody>
      <PageTrail
        items={
          source
            ? [
                { label: source.name, href: `/broadcasts/${source.id}` },
                { label: kind.campaign ? 'Edit' : 'Duplicate' },
              ]
            : [{ label: title }]
        }
      />
      <PageHeader title={title} description={description} status={status} actions={actions} />
      {children}
    </PageBody>
  );
}

export function CampaignComposer(props: ComposerProps) {
  const [source] = useState(props.campaign ?? props.copyFrom);
  const session = useApi<Session>('session');
  const templates = useApi<Template[]>('templates');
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
  const [root, setRoot] = useState<RootCampaign>();
  const [error, setError] = useState<Error>();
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
  useEffect(() => {
    if (!source) return;
    let current = true;
    api<RootCampaign>(`platform/broadcasts/${source.id}`).then(
      (value) => current && setRoot(value),
      (error) => current && setError(error),
    );
    return () => {
      current = false;
    };
  }, [source, attempt]);
  const settled = !source || production || !templates.isPending;
  const failure = session.error ?? error;
  const waiting = !session.data || !settled || (owned && !content) || Boolean(source && !root);
  const skeleton = useDelayed(waiting && !failure);
  if (failure || waiting || skeleton)
    return (
      <ComposerPage {...props} source={source}>
        {failure ? (
          <EmptyState
            kind="failure"
            className={styles.failure}
            title="The editor could not be opened"
            action={
              <Button
                variant="outline"
                onClick={() => {
                  if (session.error) void session.refetch();
                  setError(undefined);
                  setAttempt(attempt + 1);
                }}
              >
                Try again
              </Button>
            }
            secondary={
              <Button variant="ghost" onClick={props.close}>
                Close
              </Button>
            }
          >
            {failure.message}
          </EmptyState>
        ) : (
          <div className={styles.waiting}>{skeleton && <Skeleton height={480} />}</div>
        )}
      </ComposerPage>
    );
  return (
    <CampaignForm
      {...props}
      campaign={props.campaign && source}
      copyFrom={props.copyFrom && source}
      production={session.data.principal.production}
      content={content}
      root={root}
    />
  );
}

function CampaignForm({
  production,
  campaign,
  copyFrom,
  content: savedContent,
  root,
  listId = '',
  close,
  complete,
}: ComposerProps & { production: boolean; content?: Content; root?: RootCampaign }) {
  const client = useQueryClient();
  const drafts = useDrafts();
  const id = useId();
  const abTests = useAbTests();
  const templates = useApi<Template[]>('templates');
  const lists = useApi<ContactList[]>('contact-lists');
  const segments = useApi<Named[]>('audience-segments');
  const topics = useApi<Named[]>('audience-topics');
  const source = campaign ?? copyFrom;
  const initial = initialDraft(production, source, listId, savedContent, root?.utm);
  if (campaign) initial.updated_at = campaign.updated_at;
  if (copyFrom) initial.name = `${copyFrom.name.slice(0, 111)} — copy`;
  const draft = useEditorDraft<CampaignDraft>(
    `campaign:${campaign?.id ?? (copyFrom ? `copy:${copyFrom.id}` : `new:${listId || 'all'}`)}`,
    initial,
  );
  const value = draft.value!;
  const [error, setError] = useState<Error>();
  const [preview, setPreview] = useState<CampaignPreview>();
  const [previewContact, setPreviewContact] = useState<PreviewContact>();
  const [previewBusy, setPreviewBusy] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [start, setStart] = useState({ step: source ? 3 : 0, run: 0, errors: false });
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
    setPreviewBusy(false);
    if ('audience' in change || 'list_id' in change || 'segment_id' in change)
      setPreviewContact(undefined);
    draft.setValue({ ...value, ...change });
  };
  const plan = (change: Pick<Partial<CampaignDraft>, 'timing' | 'day' | 'time'>) =>
    draft.setValue({ ...value, ...change });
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
  const options = [templates, lists, segments, topics];
  const optionsError = options.find((query) => query.error)?.error;

  async function compose() {
    if (production || busy || value.mode === 'compose') return;
    if (value.composed || !source || !value.template_id) {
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
      setError(error as Error);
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
      if (current()) setError(error as Error);
    } finally {
      if (current()) setPreviewBusy(false);
    }
  }

  const nameId = `${id}-name`;
  const senderId = `${id}-sender`;
  const targetId = `${id}-target`;
  const contentId = `${id}-content`;
  const tagsId = `${id}-tags`;
  const whenId = `${id}-when`;
  const speedId = `${id}-speed`;
  const need = (problem: boolean, at: string, message: string): FormError[] =>
    problem ? [{ id: at, message }] : [];
  const audienceErrors = [
    ...need(!value.name.trim(), nameId, 'Give the campaign a name.'),
    ...need(
      !/^\S+@\S+\.\S+$/.test(value.sender.trim()),
      senderId,
      'Write the address the email comes from.',
    ),
    ...need(value.audience === 'list' && !value.list_id, targetId, 'Choose a contact list.'),
    ...need(value.audience === 'segment' && !value.segment_id, targetId, 'Choose a segment.'),
  ];
  const contentErrors = [
    ...need(
      value.mode === 'compose' && !(value.subject.trim() && value.html.trim()),
      contentId,
      'Write your email first: it needs a subject and content.',
    ),
    ...need(value.mode === 'template' && !value.template_id, contentId, 'Choose a template.'),
    ...abTestErrors(value.ab),
    ...need(
      Boolean(value.utm) && !cleanUtm(value.utm),
      tagsId,
      'Fill in at least one tag, or turn link tags off.',
    ),
  ];
  const scheduleErrors = [
    ...need(
      value.timing === 'later' && !isFuture(value.day, value.time),
      whenId,
      'Choose a date and time in the future.',
    ),
    ...need(
      !(value.rate_per_second >= 1 && value.rate_per_second <= 50),
      speedId,
      'Choose 1 to 50 emails per second.',
    ),
  ];
  const problems = [audienceErrors, contentErrors, scheduleErrors];
  const say = (show: boolean, errors: FormError[], at: string) =>
    show ? errors.find((error) => error.id === at)?.message : undefined;

  async function save() {
    if (pending.current || busy) return;
    const wrong = problems.findIndex((errors) => errors.length);
    if (wrong >= 0) {
      setStart({ step: wrong, run: start.run + 1, errors: true });
      return;
    }
    pending.current = true;
    setError(undefined);
    const generation = drafts.generation();
    let finish: (() => void) | undefined;
    try {
      let subject = value.subject;
      let variables = value.variables;
      if (value.ab) {
        if (value.mode === 'template')
          subject = (
            await api<Content>(`templates/${value.template_id}?version=${value.template_version}`)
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
        if (drafts.generation() !== generation) return;
      }
      const main = mainEmail(subject);
      const sameTest =
        campaign &&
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
        ...(campaign ? { updated_at: value.updated_at } : {}),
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
      const submitted = campaign ? value : { ...value, request };
      if (!campaign) draft.setValue(submitted);
      finish = draft.startSaving();
      const saved = await api<{ id: string; updated_at?: string }>(
        campaign ? `broadcasts/${campaign.id}` : 'broadcasts',
        campaign ? 'PATCH' : 'POST',
        body,
        campaign ? undefined : request.key,
      );
      if (drafts.generation() !== generation) return;
      const tags = cleanUtm(value.utm);
      let updated_at = saved.updated_at;
      if (JSON.stringify(tags) !== JSON.stringify(campaign ? cleanUtm(root?.utm) : null)) {
        try {
          await api(`platform/broadcasts/${saved.id}`, 'PATCH', { utm: tags });
          if (campaign) updated_at = (await api<Campaign>(`broadcasts/${saved.id}`)).updated_at;
        } catch (problem) {
          if (campaign) draft.setValue({ ...submitted, updated_at });
          throw new Error(
            `The draft is saved, but its link tags are not. ${(problem as Error).message} Save again to finish.`,
          );
        }
        if (drafts.generation() !== generation) return;
      }
      draft.saved(
        submitted,
        campaign ? { ...submitted, updated_at, timing: 'draft', day: '', time: '' } : initial,
      );
      void client.invalidateQueries({ queryKey: ['api'] });
      complete(saved.id, {
        timing: value.timing,
        ...(value.timing === 'later'
          ? { at: new Date(`${value.day}T${value.time}`).toISOString() }
          : {}),
      });
    } finally {
      finish?.();
      pending.current = false;
    }
  }

  const list = lists.data?.find((item) => item.id === value.list_id);
  const segment = segments.data?.find((item) => item.id === value.segment_id);
  const topic = topics.data?.find((item) => item.id === value.topic_id);
  const template = templates.data?.find((item) => item.id === value.template_id);
  const audienceName =
    value.audience === 'list'
      ? list?.name
      : value.audience === 'segment'
        ? segment?.name
        : 'All contacts';
  const audienceQuery =
    value.audience === 'list' && value.list_id
      ? `&list_id=${encodeURIComponent(value.list_id)}`
      : value.audience === 'segment' && value.segment_id
        ? `&segment_id=${encodeURIComponent(value.segment_id)}`
        : '';
  const mainSubject =
    value.mode === 'compose' || (value.ab?.first && sameSource)
      ? value.ab
        ? firstSubject(value.ab, mainEmail(value.subject))
        : value.subject
      : undefined;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll('_', ' ');
  const leaves =
    value.timing === 'now'
      ? 'Right after you confirm'
      : value.timing === 'later'
        ? isFuture(value.day, value.time)
          ? `${momentText(`${value.day}T${value.time}`).replace(/^./, (first) => first.toUpperCase())}`
          : 'Pick a new time'
        : 'Not yet, it stays a draft';

  const steps: WizardStep[] = [
    {
      label: 'Audience',
      summary: (value.name && audienceName) || 'Who gets it',
      title: 'Name it and choose who gets it',
      description: 'People who unsubscribed or whose address is blocked are left out on their own.',
      errors: audienceErrors,
      content: ({ showErrors }) => (
        <>
          <FieldRow>
            <Field
              id={nameId}
              label="Campaign name"
              help="Only your team sees this."
              error={say(showErrors, audienceErrors, nameId)}
            >
              <Input
                maxLength={120}
                autoComplete="off"
                value={value.name}
                onChange={(event) => update({ name: event.target.value })}
                placeholder="October product update"
              />
            </Field>
            <Field
              id={senderId}
              label="From address"
              help="On a domain you verified in this environment."
              error={say(showErrors, audienceErrors, senderId)}
            >
              <Input
                type="email"
                maxLength={998}
                value={value.sender}
                onChange={(event) => update({ sender: event.target.value })}
                placeholder="news@yourdomain.com"
              />
            </Field>
          </FieldRow>
          <div className={styles.choice}>
            <p aria-hidden="true">Who gets it</p>
            <ChoiceCards
              label="Who gets it"
              value={value.audience}
              onValueChange={(audience) =>
                update({ audience: audience as CampaignDraft['audience'] })
              }
            >
              <ChoiceCard
                value="list"
                icon={<List />}
                title="Contact list"
                description="People you imported or added to one list."
              />
              <ChoiceCard
                value="segment"
                icon={<Users />}
                title="Audience segment"
                description="Everyone who matches a rule right now."
              />
              <ChoiceCard
                value="all"
                icon={<Send />}
                title="All contacts"
                description="Everyone in this environment."
              />
            </ChoiceCards>
          </div>
          {value.audience === 'list' && (
            <Field
              id={targetId}
              label="Target contact list"
              help={list && `${people(list.contact_count)} on this list.`}
              error={say(showErrors, audienceErrors, targetId)}
            >
              <Combobox
                label="Target contact list"
                noun="list"
                placeholder="Search or choose a list"
                loading={lists.isPending}
                value={value.list_id || null}
                onValueChange={(list_id) => update({ list_id })}
                options={(lists.data ?? []).map((item) => ({
                  value: item.id,
                  label: item.name,
                  hint: item.contact_count.toLocaleString(),
                }))}
              />
            </Field>
          )}
          {value.audience === 'segment' && (
            <Field
              id={targetId}
              label="Target segment"
              error={say(showErrors, audienceErrors, targetId)}
            >
              <Combobox
                label="Target segment"
                noun="segment"
                placeholder="Search or choose a segment"
                loading={segments.isPending}
                value={value.segment_id || null}
                onValueChange={(segment_id) => update({ segment_id })}
                options={(segments.data ?? []).map((item) => ({
                  value: item.id,
                  label: item.name,
                }))}
              />
            </Field>
          )}
          <Field
            label="Audience topic"
            optional
            help="People who opted out of this topic are left out too."
          >
            <Select
              value={value.topic_id || 'none'}
              onValueChange={(next) => update({ topic_id: next === 'none' ? '' : next })}
            >
              <SelectItem value="none">No topic</SelectItem>
              {topics.data?.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </Select>
          </Field>
        </>
      ),
    },
    {
      label: 'Content',
      summary:
        (value.mode === 'template' ? template?.name : value.html && value.subject) ||
        'What it says',
      title: 'Write the email',
      description: 'Design it here, write your own HTML, or use a template you saved before.',
      errors: contentErrors,
      content: ({ showErrors }) => (
        <>
          <div className={styles.source}>
            {' '}
            <Segmented
              id={contentId}
              tabIndex={-1}
              label="Campaign content source"
              value={value.mode}
              onValueChange={(mode) =>
                mode === 'compose' ? void compose() : update({ mode: 'template' })
              }
            >
              <Segment value="compose" disabled={production || copyBusy}>
                Write email
              </Segment>
              <Segment value="template">Use saved template</Segment>
            </Segmented>
          </div>
          {production && (
            <Banner tone="blue">
              Emails are written in Development and published from there. Campaigns in Production
              use published templates.
            </Banner>
          )}
          {value.mode === 'compose' ? (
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
          ) : (
            <Field
              label="Email template"
              help="This version stays with the campaign, even if the template changes later."
              error={say(showErrors, contentErrors, contentId)}
            >
              <Combobox
                label="Email template"
                noun="template"
                placeholder="Search or choose a template"
                loading={templates.isPending}
                leading={<FileText size={16} aria-hidden="true" />}
                value={value.template_id || null}
                onValueChange={(template_id) =>
                  update({
                    template_id,
                    template_version:
                      templates.data?.find((item) => item.id === template_id)?.current_version ?? 1,
                  })
                }
                options={(templates.data ?? []).map((item) => ({
                  value: item.id,
                  label: `${item.name} · v${
                    item.id === value.template_id ? value.template_version : item.current_version
                  }`,
                }))}
              />
            </Field>
          )}
          {(value.ab || abTests) && (
            <div className={styles.part}>
              <AbTestFields
                value={value.ab}
                showErrors={showErrors}
                onChange={(ab) => {
                  const { ab: _previous, ...rest } = value;
                  draft.setValue(ab ? { ...rest, ab } : rest);
                }}
                templates={value.mode === 'compose' ? templates.data : undefined}
                mainSubject={mainSubject}
              />
            </div>
          )}
          <LinkTags
            id={tagsId}
            value={value.utm}
            name={value.name}
            html={value.mode === 'compose' ? value.html : ''}
            error={say(showErrors, contentErrors, tagsId)}
            onChange={(utm) => {
              const { utm: _previous, ...rest } = value;
              draft.setValue(utm ? { ...rest, utm } : rest);
            }}
          />
          <div className={styles.part}>
            <PreviewRecipient
              key={`${value.audience}/${value.list_id}/${value.segment_id}`}
              selected={previewContact}
              onSelect={(contact) => {
                previewGeneration.current++;
                setPreviewBusy(false);
                setPreviewContact(contact);
                setPreview(undefined);
              }}
              audienceQuery={audienceQuery}
            />
            <div>
              <Button
                variant="outline"
                loading={previewBusy}
                disabled={
                  value.mode === 'template' ? !value.template_id : !value.subject || !value.html
                }
                leading={<Eye size={16} aria-hidden="true" />}
                onClick={() => void showPreview()}
              >
                Preview email
              </Button>
            </div>
            {preview && <CampaignPreviewPanel preview={preview} recipient={previewContact} />}
          </div>
        </>
      ),
    },
    {
      label: 'Schedule',
      summary: { draft: 'Decide later', now: 'Send now', later: leaves }[value.timing],
      title: 'When should it go out?',
      description:
        'This is only the plan. You see the number of people and confirm once more before anything is sent.',
      errors: scheduleErrors,
      content: ({ showErrors }) => (
        <>
          <ChoiceCards
            label="Delivery"
            value={value.timing}
            onValueChange={(timing) =>
              plan({
                timing: timing as Timing,
                ...(timing === 'later' && !value.day ? { day: localToday() } : {}),
              })
            }
          >
            <ChoiceCard
              value="draft"
              icon={<FileText />}
              title="Decide later"
              description="Keep it as a draft for now."
            />
            <ChoiceCard
              value="now"
              icon={<Send />}
              title="Send now"
              description="As soon as you confirm it."
            />
            <ChoiceCard
              value="later"
              icon={<CalendarClock />}
              title="Schedule"
              description="On a day and time you pick."
            />
          </ChoiceCards>
          {value.timing === 'later' && (
            <Field
              id={whenId}
              label="Send date and time"
              help={`In your time zone, ${zone}.`}
              error={say(showErrors || Boolean(value.day && value.time), scheduleErrors, whenId)}
            >
              <DateTimeField
                hourCycle={24}
                min={localToday()}
                day={value.day || null}
                time={value.time || null}
                onDayChange={(day) => plan({ day })}
                onTimeChange={(time) => plan({ time: time ?? '' })}
              />
            </Field>
          )}
          <Field
            id={speedId}
            label="Messages per second"
            help="Your workspace limits still apply. Slower is kinder to a new domain."
            error={say(showErrors, scheduleErrors, speedId)}
            className={styles.speed}
          >
            <NumberField
              min={1}
              max={50}
              value={value.rate_per_second || null}
              onValueChange={(rate) => update({ rate_per_second: rate ?? 0 })}
            />
          </Field>
        </>
      ),
    },
    {
      label: 'Review',
      summary: 'Check and save',
      title: 'Look it over',
      description:
        value.timing === 'draft'
          ? 'Saving keeps it as a draft. No email is sent.'
          : 'Saving sends nothing. Next you see the checklist and the number of people, then you confirm.',
      continueLabel: value.timing === 'draft' ? 'Save campaign draft' : 'Save and check',
      onContinue: save,
      content: ({ goTo }) => {
        const unset = <span className={styles.unset}>Not set yet</span>;
        return (
          <ReviewList>
            <ReviewItem label="Name" onEdit={() => goTo(0)}>
              {value.name || unset}
            </ReviewItem>
            <ReviewItem label="From" onEdit={() => goTo(0)}>
              {value.sender || unset}
            </ReviewItem>
            <ReviewItem
              label="Audience"
              detail={
                [
                  campaign &&
                    root?.follow_up &&
                    `A follow-up, only for ${missedText[root.follow_up.when]}`,
                  value.audience === 'list' &&
                    list &&
                    !(campaign && root?.follow_up) &&
                    people(list.contact_count),
                  value.audience === 'segment' && 'Everyone who matches when it goes out',
                  topic && `Topic: ${topic.name}`,
                ]
                  .filter(Boolean)
                  .join(' · ') || undefined
              }
              onEdit={() => goTo(0)}
            >
              {audienceName ?? unset}
            </ReviewItem>
            <ReviewItem
              label="Email"
              detail={
                value.mode === 'template'
                  ? template && `Saved template, version ${value.template_version}`
                  : value.design
                    ? 'Designed in the visual editor'
                    : value.html
                      ? 'Written in HTML'
                      : undefined
              }
              onEdit={() => goTo(1)}
            >
              {(value.mode === 'template' ? template?.name : value.subject) || unset}
            </ReviewItem>
            {value.ab && (
              <ReviewItem
                label="A/B test"
                detail={
                  value.ab.even
                    ? 'Shared between all versions'
                    : `${value.ab.percent}% of the audience, winner by ${value.ab.metric === 'open' ? 'opens' : 'clicks'} after ${value.ab.wait} ${value.ab.unit}`
                }
                onEdit={() => goTo(1)}
              >
                {value.ab.others.length + 1} versions
              </ReviewItem>
            )}
            {value.utm && (
              <ReviewItem label="Link tags" onEdit={() => goTo(1)}>
                {Object.values(cleanUtm(value.utm) ?? {}).join(', ') || unset}
              </ReviewItem>
            )}
            <ReviewItem
              label="Delivery"
              detail={`Up to ${value.rate_per_second} per second`}
              onEdit={() => goTo(2)}
            >
              {leaves}
            </ReviewItem>
          </ReviewList>
        );
      },
    },
  ];

  const problem = error ?? optionsError;
  return (
    <ComposerPage
      campaign={campaign}
      copyFrom={copyFrom}
      source={source}
      status={
        draft.dirty ? (
          <Badge tone="amber" dot title="Your changes stay in this tab until you save them.">
            Not saved yet
          </Badge>
        ) : undefined
      }
      actions={[
        ...(draft.dirty
          ? [{ label: 'Discard changes', danger: true, onSelect: () => setDiscarding(true) }]
          : []),
        {
          label: 'Save draft',
          loading: draft.pending,
          disabled: Boolean(optionsError),
          onSelect: () => void save().catch(setError),
        },
      ]}
    >
      {problem && (
        <Banner
          tone="red"
          action={
            optionsError && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => options.forEach((query) => void query.refetch())}
              >
                Retry campaign options
              </Button>
            )
          }
        >
          {problem.message}
        </Banner>
      )}
      <Wizard
        key={start.run}
        className={styles.wizard}
        label={words({ campaign, copyFrom }).title}
        inert={draft.pending || undefined}
        placement="left"
        defaultStep={start.step}
        defaultShowErrors={start.errors}
        steps={steps}
        note="No email is sent until you confirm."
        onCancel={close}
        done={<WizardDone title="Campaign saved">Opening it now.</WizardDone>}
      />
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title={campaign ? 'Discard your changes?' : 'Discard this draft?'}
        description={
          campaign
            ? 'The campaign goes back to how it was last saved.'
            : 'Everything you wrote here is removed. It was not saved yet.'
        }
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={() => {
          draft.discard();
          previewGeneration.current++;
          setPreviewContact(undefined);
          setPreview(undefined);
          setPreviewBusy(false);
          setError(undefined);
          setStart({ step: source ? 3 : 0, run: start.run + 1, errors: false });
        }}
      />
    </ComposerPage>
  );
}

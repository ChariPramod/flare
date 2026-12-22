'use client';

import {
  CircleX,
  Code,
  Copy,
  Eye,
  LayoutTemplate,
  MailQuestion,
  Pencil,
  RefreshCw,
  Send,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, ApiError, isUnknownItem, useApi } from '../lib/api';
import {
  authorName,
  canPass,
  readChecks,
  waitingText,
  type RootCampaign,
  type SendCheck,
} from '../lib/campaign-root';
import { utmFields } from '../lib/campaign-links';
import { testGroups } from '../lib/campaign-report';
import { hrefOf } from '../lib/connections';
import { ApiRequestDialog } from './api-request';
import { useAbTests } from './campaign-ab';
import { CancelCampaign, cancelledText, DeleteDraft } from './campaign-actions';
import { CampaignComposer, isFuture } from './campaign-composer';
import styles from './campaign-detail.module.css';
import { CampaignEmailView } from './campaign-email-view';
import { FollowUp, FollowUpOf } from './campaign-follow-up';
import {
  momentText,
  people,
  savedAddress,
  statusOf,
  useAudienceNames,
  useCampaignReload,
  type Campaign,
  type Content,
  type Named,
} from './campaign-model';
import { CampaignPreflight } from './campaign-preflight';
import { CampaignReport, DeliveryNotice, useTestModeText } from './campaign-report';
import { SaveAsTemplate } from './campaign-template';
import { Connections } from './connections';
import { StatusPill } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Checkbox } from './ds/checkbox';
import { DateTimeField } from './ds/date-picker';
import { localToday } from './ds/dates';
import { useDelayed } from './ds/delayed';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { PageHeader, type PageAction } from './ds/page-header';
import { PageBody, PageColumns, SectionCard } from './ds/page-layout';
import { Progress } from './ds/progress';
import { Segment, Segmented } from './ds/segmented';
import { Skeleton } from './ds/skeleton';
import { Field } from './ds/text-field';
import { TextLink } from './ds/text-link';
import { toast } from './ds/toast';
import { PageTrail } from './page-trail';
import { useQuiet } from './side-panel/sections/data';

type AudiencePreview = {
  total: number;
  eligible: number;
  snapshot: boolean;
  excluded: { unsubscribed: number; suppressed: number; topic_opt_out: number; deleted?: number };
  sample: { id: string; email: string; first_name: string; last_name: string }[];
};
const useAudience = (id: string, enabled: boolean) =>
  useApi<AudiencePreview>(`broadcasts/${id}/audience-preview`, enabled ? 10000 : undefined);
type AudienceQuery = ReturnType<typeof useAudience>;

const localTime = (at: Date) =>
  `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;

function happened(campaign: Campaign, audience: string | undefined, eligible?: number) {
  const { status, scheduled_at, started_at, sender, list_id, segment_id } = campaign;
  const known = campaign.stats?.recipients.reduce((sum, row) => sum + row.count, 0);
  const total = campaign.results?.recipients ?? known;
  const place = list_id ? ` on ${audience}` : segment_id ? ` in ${audience}` : '';
  const from = `, from ${sender}`;
  const to = (count?: number) =>
    count ? ` to ${people(count)}${place}` : ` to ${place ? audience : 'all contacts'}`;
  const at = started_at ?? scheduled_at;
  if (audience === undefined) return `From ${sender}`;
  if (status === 'draft') return `Not scheduled yet. Goes${to()}${from}`;
  if (status === 'scheduled')
    return `Goes out ${scheduled_at ? `${momentText(scheduled_at)}` : 'soon'}${to(eligible)}${from}`;
  if (status === 'sending') return `Started ${at ? momentText(at) : 'just now'}${to(total)}${from}`;
  if (status === 'canceled') return `Cancelled. It was going${to(total)}${from}`;
  const missed = campaign.stats?.recipients
    .filter((row) => ['skipped', 'failed', 'canceled'].includes(row.status))
    .reduce((sum, row) => sum + row.count, 0);
  return `Sent${at ? ` ${momentText(at)}` : ''}${to((total ?? 0) - (missed ?? 0))}${from}`;
}

function SendDialog({
  open,
  onOpenChange,
  at,
  eligible,
  campaign,
  audience,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  at?: string;
  eligible: number;
  campaign: Campaign;
  audience?: string;
  onConfirm: (anyway: boolean) => Promise<void>;
}) {
  const testMode = useTestModeText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [checks, setChecks] = useState<SendCheck[]>([]);
  const [accepted, setAccepted] = useState(false);
  const refused = checks.length > 0;
  const passable = canPass(checks);
  const reset = () => {
    setError('');
    setChecks([]);
    setAccepted(false);
  };
  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      await onConfirm(refused);
      reset();
      onOpenChange(false);
    } catch (problem) {
      const found = problem instanceof ApiError ? readChecks(problem.status, problem.body) : [];
      if (found.length) setChecks(found);
      else setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        reset();
        onOpenChange(next);
      }}
    >
      <DialogContent onInteractOutside={(event) => event.preventDefault()}>
        <DialogHeader
          title={
            refused
              ? 'This campaign is not ready'
              : at
                ? 'Schedule this campaign?'
                : 'Send this campaign now?'
          }
          description={
            refused
              ? `Nothing was sent. ${checks.length === 1 ? 'One thing needs' : `${checks.length} things need`} your attention first.`
              : `${eligible.toLocaleString()} ${eligible === 1 ? 'person gets' : 'people get'} this email. ${
                  at ? `It goes out ${momentText(at)}.` : 'Sending starts right away.'
                }`
          }
        />
        <DialogBody>
          <div className={styles.stack}>
            {refused ? (
              <>
                <ul className={styles.problems}>
                  {checks.map(({ id, title, fix }) => (
                    <li key={id}>
                      <TriangleAlert size={18} aria-hidden="true" />
                      <div>
                        <p className={styles.problem}>{title}</p>
                        <p className={styles.quiet}>{fix}</p>
                      </div>
                    </li>
                  ))}
                </ul>
                {passable && (
                  <Checkbox
                    label={at ? 'Schedule it anyway' : 'Send it anyway'}
                    description="It can wait until this is fixed, or reach nobody."
                    checked={accepted}
                    disabled={busy}
                    onCheckedChange={(next) => setAccepted(next === true)}
                  />
                )}
              </>
            ) : (
              <>
                {testMode && <Banner tone="blue">{testMode.trim()}</Banner>}
                <KeyValueList>
                  <KeyValue label="Campaign">{campaign.name}</KeyValue>
                  <KeyValue label="From">{campaign.sender}</KeyValue>
                  {audience && <KeyValue label="Audience">{audience}</KeyValue>}
                </KeyValueList>
                <p className={styles.quiet}>
                  {at
                    ? 'You can change the time or cancel until then. Anyone who unsubscribes before it goes out is skipped.'
                    : 'Emails that are already on their way cannot be called back.'}
                </p>
              </>
            )}
            {error && <Banner tone="red">{error}</Banner>}
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>
              {refused ? 'Fix it first' : 'Keep it'}
            </Button>
          </DialogClose>
          {passable && (
            <Button
              variant={refused ? 'danger' : 'primary'}
              loading={busy}
              disabled={refused && !accepted}
              leading={<Send size={16} aria-hidden="true" />}
              onClick={() => void confirm()}
            >
              {refused
                ? at
                  ? 'Schedule anyway'
                  : 'Send anyway'
                : at
                  ? 'Schedule campaign'
                  : `Send to ${people(eligible)}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeliveryCard({
  campaign,
  audience,
  audienceName,
  onCancel,
  onSent,
}: {
  campaign: Campaign;
  audience: AudienceQuery;
  audienceName?: string;
  onCancel: () => void;
  onSent: (message: string) => Promise<void>;
}) {
  const params = useSearchParams();
  const planned = campaign.status === 'scheduled';
  const [first] = useState(() => {
    const wanted = params.get('send') === 'later' ? params.get('at') : campaign.scheduled_at;
    const at = new Date(wanted ?? '');
    return Number.isNaN(at.getTime()) ? undefined : at;
  });
  const [mode, setMode] = useState(first ? 'later' : 'now');
  const [day, setDay] = useState(localToday(first));
  const [time, setTime] = useState(first ? localTime(first) : '');
  const [open, setOpen] = useState(false);
  const later = mode === 'later';
  const invalid = later && !isFuture(day, time);
  const at = later && !invalid ? new Date(`${day}T${time}`).toISOString() : undefined;
  const { data, error, isPending, isFetching } = audience;
  const empty = data?.eligible === 0;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll('_', ' ');
  return (
    <SectionCard
      role="region"
      aria-label="Delivery"
      title={planned ? 'Change delivery time' : 'Send when you are ready'}
      description={
        planned && campaign.scheduled_at
          ? `Now set to go out ${momentText(campaign.scheduled_at)}.`
          : 'You confirm once more before anything goes out.'
      }
    >
      <div className={styles.stack}>
        <Segmented block label="Delivery timing" value={mode} onValueChange={setMode}>
          <Segment value="now">Send now</Segment>
          <Segment value="later">Schedule</Segment>
        </Segmented>
        {later && (
          <Field
            label="Send date and time"
            help={`In your time zone, ${zone}.`}
            error={day && time && invalid ? 'Choose a date and time in the future.' : undefined}
          >
            <DateTimeField
              hourCycle={24}
              min={localToday()}
              day={day}
              time={time || null}
              onDayChange={setDay}
              onTimeChange={(next) => setTime(next ?? '')}
            />
          </Field>
        )}
        {empty && (
          <Banner tone="amber">
            Nobody in this audience can get the email.{' '}
            {planned ? 'Review' : 'Edit the draft or review'} your contacts first.
          </Banner>
        )}
        <Button
          variant="primary"
          disabled={!data || Boolean(error) || empty || invalid || (isFetching && isPending)}
          leading={<Send size={16} aria-hidden="true" />}
          onClick={() => setOpen(true)}
        >
          {later ? (planned ? 'Reschedule campaign' : 'Review schedule') : 'Review and send now'}
        </Button>
        {planned && (
          <Button
            variant="danger-outline"
            leading={<CircleX size={16} aria-hidden="true" />}
            onClick={onCancel}
          >
            Cancel campaign
          </Button>
        )}
      </div>
      <SendDialog
        open={open}
        onOpenChange={setOpen}
        at={at}
        eligible={data?.eligible ?? 0}
        campaign={campaign}
        audience={audienceName}
        onConfirm={async (anyway) => {
          await api(
            planned
              ? `broadcasts/${campaign.id}/schedule`
              : `platform/broadcasts/${campaign.id}/send`,
            'POST',
            { ...(at && { scheduled_at: at }), ...(anyway && { allow_blocked: true }) },
          );
          await onSent(
            at
              ? `Scheduled for ${momentText(at).replace(/^on /, '')}. You can change the time or cancel before it starts.`
              : 'Your campaign is on its way. Follow the results below.',
          );
        }}
      />
    </SectionCard>
  );
}

function AudienceCard({ query }: { query: AudienceQuery }) {
  const waiting = useDelayed(query.isPending);
  const { data, error } = query;
  const left = data
    ? [
        [data.excluded.unsubscribed, 'unsubscribed'],
        [data.excluded.suppressed, 'blocked'],
        [data.excluded.topic_opt_out, 'opted out of the topic'],
        [data.excluded.deleted ?? 0, 'deleted'],
      ].filter(([count]) => count)
    : [];
  return (
    <SectionCard
      role="region"
      aria-label="Campaign audience"
      title="Who gets it"
      action={
        <Button
          variant="ghost"
          size="sm"
          aria-label="Refresh audience"
          loading={query.isFetching && !query.isPending}
          leading={<RefreshCw size={16} aria-hidden="true" />}
          onClick={() => void query.refetch()}
        >
          Refresh
        </Button>
      }
    >
      <div className={styles.stack}>
        {error && (
          <Banner tone="red" title="The audience could not be counted">
            {error.message}
          </Banner>
        )}
        {waiting && !data && (
          <>
            <Skeleton width="60%" height={32} />
            <Skeleton shape="text" width="80%" />
          </>
        )}
        {data && (
          <>
            <div>
              <p className={styles.count}>
                <strong>{data.eligible.toLocaleString()}</strong>
                <span>of {data.total.toLocaleString()} contacts</span>
              </p>
              <Progress
                label="Share of the audience that gets this email"
                size="sm"
                tone="sage"
                value={data.eligible}
                max={Math.max(1, data.total)}
              />
            </div>
            <p className={styles.quiet}>
              {left.length
                ? `Left out: ${left.map(([count, reason]) => `${count!.toLocaleString()} ${reason}`).join(', ')}.`
                : 'Nobody is left out.'}
            </p>
            {data.sample.length > 0 && (
              <p className={styles.quiet}>
                For example {data.sample.map((contact) => contact.email).join(', ')}.
              </p>
            )}
            <p className={styles.quiet}>
              {data.snapshot
                ? 'The audience was fixed when you scheduled the campaign.'
                : 'The audience is fixed the moment you send or schedule.'}{' '}
              Anyone who unsubscribes before it goes out is skipped.
            </p>
          </>
        )}
      </div>
    </SectionCard>
  );
}

function EmailCard({
  campaign,
  eligible,
  onView,
}: {
  campaign: Campaign;
  eligible?: number;
  onView: () => void;
}) {
  const query = useApi<Content>(
    `templates/${campaign.template_id}?version=${campaign.template_version}`,
  );
  const waiting = useDelayed(query.isPending);
  const versions = campaign.variants ?? [];
  const groups =
    versions.length && campaign.test_percent && eligible
      ? testGroups(eligible, campaign.test_percent, versions.length)
      : undefined;
  return (
    <SectionCard
      title={versions.length ? 'The email, in versions' : 'The email'}
      action={
        <Button
          variant="outline"
          size="sm"
          leading={<Eye size={16} aria-hidden="true" />}
          onClick={onView}
        >
          Preview
        </Button>
      }
    >
      <div className={styles.stack}>
        {versions.length ? (
          <ul className={styles.versions}>
            {versions.map((version) => (
              <li key={version.name}>
                <span className={styles.letter} aria-hidden="true">
                  {version.name.slice(0, 1)}
                </span>
                <span>
                  <span className="visually-hidden">Version {version.name}: </span>
                  {version.subject}
                </span>
              </li>
            ))}
          </ul>
        ) : waiting ? (
          <Skeleton shape="text" width="60%" />
        ) : (
          <div>
            <p className={styles.quiet}>Subject</p>
            <p className={styles.subject}>
              {query.data?.subject ?? (query.error ? 'The email could not be loaded.' : '\u00a0')}
            </p>
          </div>
        )}
        {groups && (
          <p className={styles.quiet}>
            About {groups.tested.toLocaleString()}{' '}
            {groups.tested === 1 ? 'person gets' : 'people get'} one of {versions.length} versions
            first, and {groups.rest.toLocaleString()} get the winner.
          </p>
        )}
        {groups && groups.tested < versions.length && (
          <Banner tone="amber">
            The test group is too small for every version. Raise the test share or choose a larger
            audience.
          </Banner>
        )}
      </div>
    </SectionCard>
  );
}

function DetailSkeleton() {
  return (
    <>
      <div className={styles.waitingHead}>
        <Skeleton width={260} height={28} />
        <Skeleton shape="text" width="44%" />
      </div>
      <PageColumns
        asideLabel="Loading"
        aside={
          <>
            <Skeleton height={196} />
            <Skeleton height={180} />
          </>
        }
      >
        <Skeleton height={420} />
        <Skeleton height={140} />
      </PageColumns>
    </>
  );
}

export function CampaignDetail({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<Campaign>(`broadcasts/${id}`, 3000);
  const campaign = query.data;
  const original = campaign?.follow_up;
  const upcoming = campaign ? ['draft', 'scheduled'].includes(campaign.status) : false;
  const stuck = campaign?.error && ['scheduled', 'sending'].includes(campaign.status);
  const root = useQuiet<RootCampaign>(
    upcoming || stuck ? `platform/broadcasts/${id}` : undefined,
    stuck ? 5 : 60,
  );
  const audience = useAudience(id, upcoming || !campaign);
  const topics = useApi<Named[]>('audience-topics');
  const nameOf = useAudienceNames();
  const removable = useAbTests() === true;
  const reload = useCampaignReload();
  const router = useRouter();
  const params = useSearchParams();
  const waiting = useDelayed(query.isPending);
  const [viewing, setViewing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [following, setFollowing] = useState(false);
  const [keeping, setKeeping] = useState(false);
  const [coding, setCoding] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const page = `/broadcasts/${id}`;

  if (!campaign || waiting)
    return (
      <PageBody>
        <PageTrail items={[{ label: 'Campaign' }]} />
        {query.error ? (
          <>
            <PageHeader title="Campaign" />
            {isUnknownItem(query.error) ? (
              <EmptyState
                kind="failure"
                headingLevel={2}
                className={styles.failure}
                title="This campaign does not exist"
                action={
                  <Button variant="outline" href="/broadcasts">
                    All campaigns
                  </Button>
                }
              >
                It may have been deleted, or it belongs to another environment.
              </EmptyState>
            ) : (
              <EmptyState
                kind="failure"
                headingLevel={2}
                className={styles.failure}
                title="This campaign could not be loaded"
                action={
                  <Button variant="outline" onClick={() => void query.refetch()}>
                    Retry campaign
                  </Button>
                }
                secondary={
                  <Button variant="ghost" href="/broadcasts">
                    All campaigns
                  </Button>
                }
              >
                {query.error.message}
              </EmptyState>
            )}
          </>
        ) : (
          waiting && <DetailSkeleton />
        )}
      </PageBody>
    );

  const editing = writable && campaign.status === 'draft' && params.get('edit') === '1';
  const copying = writable && params.get('copy') === '1';
  if (editing || copying)
    return (
      <CampaignComposer
        key={editing ? 'edit' : 'copy'}
        {...(editing ? { campaign } : { copyFrom: campaign })}
        close={() => router.replace(page)}
        complete={(saved, delivery) => router.replace(savedAddress(saved, delivery))}
      />
    );

  const status = statusOf(campaign);
  const held = stuck && root.data?.waiting && waitingText(root.data.waiting, momentText);
  const author = root.data?.created_by && authorName(root.data.created_by);
  const tags = utmFields.flatMap(({ key }) => campaign.utm?.[key] ?? []);
  const audienceName = nameOf(campaign);
  const audienceHref = campaign.list_id
    ? hrefOf('list', { id: campaign.list_id })
    : campaign.segment_id
      ? hrefOf('segment', { id: campaign.segment_id })
      : '/audience/contacts';
  const topic = topics.data?.find((item) => item.id === campaign.topic_id);
  const refresh = async () => {
    await query.refetch();
    await audience.refetch();
    void reload();
  };
  const view: PageAction = {
    label: 'View email',
    icon: <Eye size={16} aria-hidden="true" />,
    onSelect: () => setViewing(true),
  };
  const duplicate: PageAction = {
    label: 'Duplicate as draft',
    icon: <Copy size={16} aria-hidden="true" />,
    onSelect: () => router.push(`${page}?copy=1`),
  };
  const keep: PageAction = {
    label: 'Save as template',
    icon: <LayoutTemplate size={16} aria-hidden="true" />,
    onSelect: () => setKeeping(true),
  };
  const code: PageAction = {
    label: upcoming ? 'Send it from code' : 'Read the results from code',
    icon: <Code size={16} aria-hidden="true" />,
    onSelect: () => setCoding(true),
  };
  const actions = !writable
    ? [view, code]
    : campaign.status === 'draft'
      ? [
          view,
          duplicate,
          keep,
          code,
          ...(removable
            ? [
                {
                  label: 'Delete draft',
                  icon: <Trash2 size={16} aria-hidden="true" />,
                  danger: true,
                  onSelect: () => setDeleting(true),
                },
              ]
            : []),
        ]
      : campaign.status === 'scheduled'
        ? [view, duplicate, keep, code]
        : campaign.status === 'sending'
          ? [
              view,
              keep,
              code,
              {
                label: 'Cancel campaign',
                icon: <CircleX size={16} aria-hidden="true" />,
                danger: true,
                onSelect: () => setCancelling(true),
              },
            ]
          : [view, duplicate, keep, code];
  const primary = !writable
    ? undefined
    : campaign.status === 'draft'
      ? {
          label: 'Edit draft',
          icon: <Pencil size={16} aria-hidden="true" />,
          onSelect: () => router.push(`${page}?edit=1`),
        }
      : campaign.status === 'scheduled'
        ? undefined
        : campaign.status === 'sent'
          ? {
              label: 'Follow up',
              icon: <MailQuestion size={16} aria-hidden="true" />,
              onSelect: () => setFollowing(true),
            }
          : duplicate;
  const wanted = campaign.status === 'draft' ? params.get('send') : null;

  return (
    <PageBody>
      <PageTrail items={[{ label: campaign.name }]} />
      <PageHeader
        title={campaign.name}
        status={
          <StatusPill tone={status.tone} live={status.live}>
            {status.label}
          </StatusPill>
        }
        description={happened(campaign, audienceName, audience.data?.eligible)}
        actions={actions}
        primary={primary}
      />
      <DeliveryNotice />
      {query.error && (
        <Banner
          tone="red"
          title="This page could not be refreshed"
          action={
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
              Retry campaign
            </Button>
          }
        >
          {query.error.message}
        </Banner>
      )}
      {held ? (
        <Banner tone="amber" title={held.title}>
          {held.message} {held.next}
        </Banner>
      ) : (
        campaign.error &&
        !['scheduled', 'sending'].includes(campaign.status) && (
          <Banner tone="red" title="Sending stopped">
            {campaign.error}
          </Banner>
        )
      )}
      {wanted && !confirmed && writable && (
        <Banner tone="blue" title="Your draft is saved">
          Nothing has been sent. Read the checklist, then confirm the delivery.
        </Banner>
      )}
      {upcoming ? (
        <PageColumns
          asideLabel="Delivery and audience"
          aside={
            <>
              {writable ? (
                <DeliveryCard
                  campaign={campaign}
                  audience={audience}
                  audienceName={audienceName}
                  onCancel={() => setCancelling(true)}
                  onSent={async (message) => {
                    setConfirmed(true);
                    toast.success(message);
                    router.replace(page);
                    await refresh();
                  }}
                />
              ) : (
                <SectionCard title="Delivery">
                  <p className={styles.quiet}>
                    You can look at this campaign but not send or change it. Ask an owner or an
                    admin if you need to.
                  </p>
                </SectionCard>
              )}
              <AudienceCard query={audience} />
            </>
          }
        >
          <CampaignPreflight
            key={`${id}:${campaign.template_version}:${campaign.sender}:${campaign.topic_id}:${campaign.list_id}:${campaign.segment_id}`}
            id={id}
            writable={writable}
          />
          <EmailCard
            campaign={campaign}
            eligible={audience.data?.eligible}
            onView={() => setViewing(true)}
          />
          <SectionCard title="Details">
            <KeyValueList>
              <KeyValue label="From" copy={campaign.sender}>
                {campaign.sender}
              </KeyValue>
              <KeyValue label="Audience">
                {audienceName ? (
                  <TextLink href={audienceHref} variant="inherit">
                    {audienceName}
                  </TextLink>
                ) : (
                  '\u00a0'
                )}
              </KeyValue>
              {original && (
                <KeyValue label="Follow-up to">
                  <FollowUpOf {...original} />
                </KeyValue>
              )}
              {campaign.topic_id && (
                <KeyValue label="Topic">
                  {topic ? (
                    <TextLink href={hrefOf('audience-topic', topic)} variant="inherit">
                      {topic.name}
                    </TextLink>
                  ) : (
                    '\u00a0'
                  )}
                </KeyValue>
              )}
              {author && <KeyValue label="Written by">{author}</KeyValue>}
              {tags.length > 0 && <KeyValue label="Link tags">{tags.join(', ')}</KeyValue>}
              <KeyValue label="Speed">Up to {campaign.rate_per_second} emails per second</KeyValue>
              <KeyValue label="Campaign ID" mono copy={campaign.id}>
                {campaign.id}
              </KeyValue>
            </KeyValueList>
          </SectionCard>
          <Connections kind="broadcast" id={id} />
        </PageColumns>
      ) : (
        <>
          <CampaignReport campaign={campaign} />
          <Connections kind="broadcast" id={id} />
        </>
      )}
      {viewing && <CampaignEmailView campaign={campaign} close={() => setViewing(false)} />}
      <DeleteDraft
        id={id}
        name={campaign.name}
        open={deleting}
        onOpenChange={setDeleting}
        onDone={() => router.push('/broadcasts')}
      />
      <CancelCampaign
        id={id}
        name={campaign.name}
        status={campaign.status}
        open={cancelling}
        onOpenChange={setCancelling}
        onDone={async () => {
          toast.success(cancelledText(campaign.name, campaign.status));
          await refresh();
        }}
      />
      <SaveAsTemplate
        key={campaign.name}
        campaign={campaign}
        open={keeping}
        onClose={() => setKeeping(false)}
      />
      <ApiRequestDialog
        open={coding}
        onOpenChange={setCoding}
        title={code.label}
        description={
          upcoming
            ? 'Starts this campaign right away, for example at the end of a release script. It reads your key from FLARE_API_KEY.'
            : 'The same numbers as on this page, for your own dashboard. It reads your key from FLARE_API_KEY.'
        }
        call={
          upcoming
            ? { method: 'POST', path: `/broadcasts/${id}/send`, body: {} }
            : { path: `/broadcasts/${id}/statistics` }
        }
      />
      {following && <FollowUp campaign={campaign} close={() => setFollowing(false)} />}
    </PageBody>
  );
}

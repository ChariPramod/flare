'use client';
import { Ban, Link2, Paperclip, Send } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, date, pretty, useAction, useApi } from '../lib/api';
import { deliveryLabel } from '../lib/email-status';
import type { TimelineEntry } from '../lib/email-timeline';
import { holdReason } from '../lib/hold-reasons';
import { Compose, type EmailRequest } from './compose-email';
import { Badge } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DataList, DataListItem } from './ds/data-list';
import { ConfirmDialog } from './ds/dialog';
import { EventTimeline, TimelineEvent } from './ds/event-timeline';
import { formatBytes } from './ds/files';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { PageHeader } from './ds/page-header';
import { PageBody, PageColumns, SectionCard } from './ds/page-layout';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { Field, Input } from './ds/text-field';
import { TextLink } from './ds/text-link';
import { ResendDialog, ShareDialog } from './email-actions';
import { EmailTimeline } from './email-timeline';
import { PageTrail } from './page-trail';
import { SendingAccess } from './sending-access';
import {
  DeliveryPill,
  DetailSkeleton,
  EmailFrame,
  lockedEmail,
  message as textOf,
  NotFound,
  PlainText,
  ProblemBanner,
  Source,
  Waiting,
  waitingToLeave,
  words,
} from './sending-parts';
import styles from './sending.module.css';

type Email = {
  id: string;
  status: string;
  scheduled_at: string;
  created_at: string;
  request: EmailRequest;
  recipients: { address: string; kind: string; status: string }[];
  events: { type: string; recipient: string; created_at: string }[];
  attempts: {
    provider: string;
    ordinal: number;
    status: string;
    error?: string;
    started_at: string;
  }[];
  error?: string;
  delivery_started_at?: string;
  hold_reason?: string | null;
  next_attempt_at?: string | null;
  traffic_class?: 'transactional' | 'marketing' | null;
  route_snapshot?: { id: string; revision: number } | null;
};

type Extras = {
  broadcast_id?: string | null;
  recipients: {
    address: string;
    kind: string;
    open_count: number;
    click_count: number;
    error: string | null;
  }[];
  attachments: {
    id: string;
    filename: string | null;
    size: number;
    content_type: string;
    download_url: string;
  }[];
};

const meanings: Record<string, string> = {
  sent: 'The sending provider accepted this message. Delivery feedback from the receiving server is still pending.',
  delivered:
    'Provider feedback confirms delivery to the receiving server. Inbox placement is not measured here.',
  delivery_delayed:
    'The provider reports a delivery delay. Recipient feedback will appear in the timeline when it arrives.',
  scheduled:
    'Flare has saved this message for its scheduled time. Sending policy and quota are checked when it becomes due.',
  queued:
    'Flare has saved this message for processing. Provider acceptance and delivery feedback will appear separately.',
};

function Note({
  label,
  tone,
  title,
  children,
}: {
  label: string;
  tone: 'blue' | 'sage' | 'amber';
  title: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={label}>
      <Banner tone={tone} title={title}>
        <div className={styles.noteWords}>{children}</div>
      </Banner>
    </section>
  );
}

function HoldNote({ email }: { email: Email }) {
  const reason = email.hold_reason ? holdReason(email.hold_reason) : undefined;
  return (
    <Note
      label="Email on hold"
      tone="amber"
      title={reason ? `On hold: ${reason.short.toLowerCase()}` : 'Sending is on hold'}
    >
      <p>
        {reason
          ? `${reason.meaning} ${reason.next}`
          : 'A sending restriction must be resolved before delivery can continue. Ask your platform operator what is needed.'}
      </p>
      {email.next_attempt_at && (
        <p>
          Next eligibility check: {date(email.next_attempt_at)}. This is not a delivery guarantee.
        </p>
      )}
      {reason?.href && (
        <p>
          <TextLink href={reason.href} arrow>
            {reason.link}
          </TextLink>
        </p>
      )}
    </Note>
  );
}

function StatusNotes({ email, uncertain }: { email: Email; uncertain: boolean }) {
  const failed = email.recipients.filter(({ status }) => status === 'failed').length;
  const meaning = meanings[email.status];
  return (
    <>
      {uncertain && (
        <Note
          label="Uncertain email acceptance"
          tone="amber"
          title={
            failed
              ? 'Provider acceptance is uncertain'
              : 'An earlier attempt had uncertain acceptance'
          }
        >
          <p>
            A recorded transport attempt ended without a confirmed acceptance result. The provider
            may have received the message. Automatic retries and failover do not replay ambiguous
            attempts.
          </p>
          <p>
            {failed
              ? `${failed} ${failed === 1 ? 'recipient currently has' : 'recipients currently have'} failed status. Provider acceptance for these recipients may still be uncertain; review their individual events before sending again.`
              : 'Current recipient statuses are shown below. The earlier ambiguous attempt remains in the history; its outcome is not inferred from the message’s overall status.'}
          </p>
          <p>
            Ask your platform operator to reconcile the attempt with provider evidence before
            sending again.
          </p>
        </Note>
      )}
      {meaning && (
        <Note
          label="Email delivery status"
          tone={
            email.status === 'delivered'
              ? 'sage'
              : email.status === 'delivery_delayed'
                ? 'amber'
                : 'blue'
          }
          title={words(deliveryLabel(email.status))}
        >
          <p>{meaning}</p>
          {email.next_attempt_at && <p>Next attempt eligibility: {date(email.next_attempt_at)}.</p>}
        </Note>
      )}
      {email.status === 'held' && <HoldNote email={email} />}
    </>
  );
}

const attemptTones: Record<string, 'sage' | 'amber' | 'red'> = {
  accepted: 'sage',
  ambiguous: 'amber',
  permanent_failure: 'red',
};

function RecordedTimeline({ email }: { email: Email }) {
  return (
    <SectionCard title="Timeline" role="region" aria-label="Timeline">
      <EventTimeline className={styles.timeline}>
        <TimelineEvent
          name="Accepted by Flare"
          time={date(email.created_at)}
          dateTime={email.created_at}
        />
        {email.attempts.map((attempt) => (
          <TimelineEvent
            key={attempt.ordinal}
            name={`${attempt.provider} · ${attempt.status.replaceAll('_', ' ')}`}
            tone={attemptTones[attempt.status]}
            detail={attempt.error}
            time={date(attempt.started_at)}
            dateTime={attempt.started_at}
          />
        ))}
        {email.events.map((event, index) => (
          <TimelineEvent
            key={index}
            name={event.type}
            detail={event.recipient}
            time={date(event.created_at)}
            dateTime={event.created_at}
          />
        ))}
      </EventTimeline>
    </SectionCard>
  );
}

function Content({ id, request }: { id: string; request: EmailRequest }) {
  const [tab, setTab] = useState('preview');
  const [mime, setMime] = useState<{ source?: string; error?: unknown }>();
  const load = async () => {
    setMime(undefined);
    try {
      setMime({ source: (await api<{ source: string }>(`emails/${id}/source`)).source });
    } catch (error) {
      setMime({ error });
    }
  };
  return (
    <SectionCard title="Content">
      <Tabs
        value={tab}
        onValueChange={(next) => {
          setTab(next);
          if (next === 'raw') void load();
        }}
      >
        <TabsList label="Sent email content">
          <Tab value="preview">Preview</Tab>
          <Tab value="text">Plain text</Tab>
          <Tab value="request">Request</Tab>
          <Tab value="raw">Raw MIME</Tab>
        </TabsList>
        <TabPanel value="preview">
          {request.html ? (
            <EmailFrame title="Email preview" document={lockedEmail(request.html)} />
          ) : (
            <PlainText>{request.text || 'This email has no content to preview.'}</PlainText>
          )}
        </TabPanel>
        <TabPanel value="text">
          <PlainText>{request.text || 'No plain-text part'}</PlainText>
        </TabPanel>
        <TabPanel value="request">
          <Source language="JSON" code={pretty(request)} />
        </TabPanel>
        <TabPanel value="raw">
          {!mime ? (
            <Waiting>Loading the MIME source…</Waiting>
          ) : mime.error ? (
            <ProblemBanner
              title="MIME source could not be loaded"
              error={mime.error}
              onRetry={() => void load()}
            />
          ) : (
            <Source language="MIME" code={mime.source || 'No MIME source available.'} />
          )}
        </TabPanel>
      </Tabs>
    </SectionCard>
  );
}

function ScheduleCard({ id }: { id: string }) {
  const [schedule, setSchedule] = useState('');
  const reschedule = useAction(`emails/${id}`, 'PATCH');
  return (
    <SectionCard title="Schedule">
      <form
        className={styles.fields}
        onSubmit={(event) => {
          event.preventDefault();
          if (!schedule.trim() || reschedule.isPending) return;
          reschedule.mutate({ scheduled_at: schedule }, { onSuccess: () => setSchedule('') });
        }}
      >
        <Field
          label="Reschedule"
          help="Natural language uses UTC."
          error={reschedule.error && textOf(reschedule.error)}
        >
          <Input
            value={schedule}
            autoComplete="off"
            placeholder="tomorrow at 9am"
            onChange={(event) => setSchedule(event.target.value)}
          />
        </Field>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={!schedule.trim()}
          loading={reschedule.isPending}
        >
          Update schedule
        </Button>
      </form>
    </SectionCard>
  );
}

const times = (count: number, verb: string) =>
  count > 0 && `${verb} ${count === 1 ? 'once' : `${count.toLocaleString('en')} times`}`;

function recipientDetail(kind: string, extra?: Extras['recipients'][number]) {
  return [
    words(kind),
    extra && times(extra.open_count, 'opened'),
    extra && times(extra.click_count, 'clicked'),
    extra?.error,
  ]
    .filter(Boolean)
    .join(' · ');
}

function Files({ request, files }: { request: EmailRequest; files?: Extras['attachments'] }) {
  if (files?.length)
    return (
      <DataList title="Attachments" count={files.length}>
        {files.map(({ id, filename, size, content_type, download_url }) => (
          <DataListItem
            key={id}
            leading={<Paperclip size={16} aria-hidden="true" />}
            title={filename || 'Unnamed'}
            detail={`${formatBytes(size)} · ${content_type}`}
            action={
              <TextLink href={download_url} external>
                Open
              </TextLink>
            }
          />
        ))}
      </DataList>
    );
  if (!request.attachments.length) return null;
  return (
    <SectionCard title="Attachments">
      <ul className={styles.files}>
        {request.attachments.map(({ filename, content_type, size }, index) => (
          <li key={index}>
            <Paperclip size={16} aria-hidden="true" />
            <span>{filename || 'Unnamed'}</span>
            <Badge>{size === undefined ? content_type : formatBytes(size)}</Badge>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

function recipientLine({ to }: EmailRequest) {
  const more = to.length - 1;
  return `To ${to[0]}${more > 0 ? ` and ${more} more` : ''}`;
}

export function EmailDetail({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<Email>(`emails/${id}`, 5000);
  const timeline = useApi<{ data: TimelineEntry[] }>(`platform/emails/${id}/timeline`, 5000);
  const extras = useApi<Extras>(`platform/emails/${id}`, 15000);
  const cancel = useAction(`emails/${id}/cancel`, 'POST', false, {
    successMessage: 'Email cancellation requested',
  });
  const [canceling, setCanceling] = useState(false);
  const [composing, setComposing] = useState(false);
  const [resending, setResending] = useState(false);
  const [sharing, setSharing] = useState(false);
  if (query.isPending) return <DetailSkeleton label="Loading the email" />;
  const email = query.data;
  if (!email)
    return (
      <PageBody>
        <PageHeader title="Email" />
        <NotFound
          title="This email could not be loaded"
          error={query.error}
          back={{ label: 'All emails', href: '/emails' }}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </PageBody>
    );
  const { request } = email;
  const title = request.subject || '(No subject)';
  const uncertain = email.attempts.some(({ status }) => status === 'ambiguous');
  const waiting = waitingToLeave.includes(email.status);
  const changeable = writable && waiting && !email.delivery_started_at;
  const hasContent = Boolean(request.html || request.text);
  const repeatable = writable && !waiting && !uncertain && hasContent;
  return (
    <PageBody>
      <PageTrail items={[{ label: title }]} />
      <PageHeader
        title={title}
        status={
          <DeliveryPill status={email.status} uncertain={uncertain && email.status === 'failed'} />
        }
        description={recipientLine(request)}
        actions={[
          ...(repeatable
            ? [
                {
                  label: 'Send again',
                  icon: <Send size={16} aria-hidden="true" />,
                  onSelect: () => setResending(true),
                },
              ]
            : []),
          ...(writable && hasContent
            ? [
                {
                  label: 'Share',
                  icon: <Link2 size={16} aria-hidden="true" />,
                  onSelect: () => setSharing(true),
                },
              ]
            : []),
          ...(changeable
            ? [
                {
                  label: 'Cancel email',
                  icon: <Ban size={16} aria-hidden="true" />,
                  danger: true,
                  onSelect: () => setCanceling(true),
                },
              ]
            : []),
        ]}
      />
      <ProblemBanner
        title="Refresh failed, showing the last loaded version"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
      <ProblemBanner title="This email stopped with an error" error={email.error} />
      <SendingAccess onlyProblems />
      <StatusNotes email={email} uncertain={uncertain} />
      <PageColumns
        asideLabel="Email details"
        aside={
          <>
            {changeable && <ScheduleCard id={id} />}
            <SectionCard title="Delivery details">
              <KeyValueList>
                <KeyValue label="From" copy={request.from}>
                  {request.from}
                </KeyValue>
                {request.reply_to?.length ? (
                  <KeyValue label="Reply to">{request.reply_to.join(', ')}</KeyValue>
                ) : null}
                <KeyValue label="Created">{date(email.created_at)}</KeyValue>
                <KeyValue label="Scheduled">{date(email.scheduled_at)}</KeyValue>
                <KeyValue label="Traffic classification">
                  {email.traffic_class ? words(email.traffic_class) : 'Not classified'}
                </KeyValue>
                {email.route_snapshot && (
                  <KeyValue label="Provider route">
                    {email.route_snapshot.id} · Revision {email.route_snapshot.revision}
                  </KeyValue>
                )}
                {extras.data?.broadcast_id && (
                  <KeyValue label="Sent by">
                    <TextLink href={`/broadcasts/${extras.data.broadcast_id}`}>A campaign</TextLink>
                  </KeyValue>
                )}
                <KeyValue label="Email ID" mono copy={id}>
                  {id}
                </KeyValue>
              </KeyValueList>
            </SectionCard>
            <DataList title="Recipients" count={email.recipients.length}>
              {email.recipients.map(({ address, kind, status }) => (
                <DataListItem
                  key={`${kind}/${address}`}
                  title={<span title={address}>{address}</span>}
                  detail={recipientDetail(
                    kind,
                    extras.data?.recipients.find(
                      (item) => item.address === address && item.kind === kind,
                    ),
                  )}
                  status={<DeliveryPill status={status} />}
                />
              ))}
            </DataList>
            <Files request={request} files={extras.data?.attachments} />
          </>
        }
      >
        {timeline.data ? (
          <EmailTimeline entries={timeline.data.data} />
        ) : (
          !timeline.isPending && <RecordedTimeline email={email} />
        )}
        <Content id={id} request={request} />
      </PageColumns>
      <ConfirmDialog
        open={canceling}
        onOpenChange={setCanceling}
        icon={<Ban size={18} aria-hidden="true" />}
        title={email.status === 'held' ? 'Cancel held email?' : 'Cancel scheduled email?'}
        description="This email will not be delivered. Messages already being delivered cannot be canceled."
        confirmLabel="Cancel email"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await cancel.mutateAsync({});
        }}
      />
      <ResendDialog
        id={id}
        request={request}
        open={resending}
        onOpenChange={setResending}
        onEdit={() => {
          setResending(false);
          setComposing(true);
        }}
      />
      <ShareDialog id={id} open={sharing} onOpenChange={setSharing} />
      <Compose
        open={composing}
        onOpenChange={setComposing}
        draft={{ request, trafficClass: email.traffic_class }}
      />
    </PageBody>
  );
}

'use client';
import { Download, FlaskConical, Reply } from 'lucide-react';
import { useState } from 'react';
import { api, date, notifyAuthenticationRequired, pretty, useApi } from '../lib/api';
import { browserTransfer, downloadFilename, responseJson } from '../lib/browser-transfers';
import { hrefOf } from '../lib/connections';
import { emailPreview, EMAIL_PREVIEW_CHAR_LIMIT } from '../lib/email-preview';
import type { ReceivedView } from '../lib/receiving';
import { Connections } from './connections';
import { Badge, StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DataList, DataListItem } from './ds/data-list';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { formatNumber } from './ds/motion';
import { PageHeader } from './ds/page-header';
import { PageBody, PageColumns, SectionCard } from './ds/page-layout';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { TextLink } from './ds/text-link';
import { inboundLabel, inboundTones, type InboundRow } from './inbound-row';
import { PageTrail } from './page-trail';
import { ReplyDialog, SimulateDialog } from './received-actions';
import {
  DetailSkeleton,
  EmailFrame,
  NotFound,
  PlainText,
  ProblemBanner,
  Quiet,
  Source,
  Waiting,
  words,
} from './sending-parts';
import styles from './sending.module.css';

const forwardTones: Record<string, Tone> = { failed: 'red', skipped: 'neutral', sent: 'sage' };

async function download(path: string, fallbackName: string) {
  let response: Response | null;
  try {
    response = await browserTransfer(path, 'GET');
    if (response && !response.ok) await responseJson(response);
  } catch (error) {
    notifyAuthenticationRequired(error);
    throw error;
  }
  let bytes: Blob;
  let filename: string;
  if (response) {
    bytes = await response.blob();
    filename = downloadFilename(response.headers.get('content-disposition'), fallbackName);
  } else {
    const file = await api<{ filename: string; content_type: string; content: string }>(path);
    bytes = new Blob([Uint8Array.from(atob(file.content), (v) => v.charCodeAt(0))], {
      type: 'application/octet-stream',
    });
    filename = downloadFilename(null, file.filename);
  }
  const url = URL.createObjectURL(bytes);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function InboundDetail({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<InboundRow>(`inbound/${id}`, 5000);
  const view = useApi<ReceivedView>(`platform/emails/receiving/${id}`).data;
  const [replying, setReplying] = useState(false);
  const [repeating, setRepeating] = useState(false);
  const domains = useApi<{ id: string; name: string }[]>('domains');
  const [error, setError] = useState<unknown>();
  if (query.isPending) return <DetailSkeleton label="Loading the message" />;
  const row = query.data;
  if (!row)
    return (
      <PageBody>
        <PageHeader title="Received email" />
        <NotFound
          title="This message could not be loaded"
          error={query.error}
          back={{ label: 'All received email', href: '/inbound' }}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </PageBody>
    );
  const save = (path: string, name: string) => {
    setError(undefined);
    download(path, name).catch(setError);
  };
  const title = row.subject || '(No subject)';
  const answerable = writable && view && row.status === 'parsed' && row.mail_from;
  const suspect = view?.spam && ['suspicious', 'spam'].includes(view.spam.verdict);
  const body = (html: boolean) =>
    row.status === 'parsed' ? (
      <InboundBody id={id} html={html} />
    ) : (
      <EmptyState
        size="compact"
        title={
          row.status === 'failed'
            ? 'Flare could not read this message'
            : 'Flare is reading this message'
        }
      >
        You can download the original at any time. Attempts says what happened.
      </EmptyState>
    );
  return (
    <PageBody>
      <PageTrail items={[{ label: title }]} />
      <PageHeader
        title={title}
        status={
          <StatusPill tone={inboundTones[row.status] ?? 'blue'}>
            {inboundLabel(row.status)}
          </StatusPill>
        }
        description={`${row.mail_from || 'No sender address'} → ${row.rcpt_to}`}
        actions={[
          ...(answerable
            ? [
                {
                  label: 'Reply',
                  icon: <Reply size={16} aria-hidden="true" />,
                  onSelect: () => setReplying(true),
                },
              ]
            : []),
          ...(writable && view && row.status === 'parsed'
            ? [
                {
                  label: 'Receive it again',
                  icon: <FlaskConical size={16} aria-hidden="true" />,
                  onSelect: () => setRepeating(true),
                },
              ]
            : []),
          {
            label: 'Download original MIME',
            icon: <Download size={16} aria-hidden="true" />,
            onSelect: () => save(`inbound/${id}/raw`, `${id}.eml`),
          },
        ]}
        data-tour="inbound-actions"
      />
      <ProblemBanner title="The download failed" error={error} />
      <ProblemBanner
        title="Refresh failed, showing the last loaded version"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
      <ProblemBanner title="Flare had trouble reading this message" error={row.error} />
      {suspect && (
        <Banner
          tone="amber"
          title={
            view.spam!.verdict === 'spam' ? 'This looks like spam' : 'Be careful with this message'
          }
        >
          {view.spam!.reasons.join(' ')}
        </Banner>
      )}
      <PageColumns
        asideLabel="Message details"
        aside={
          <>
            <SectionCard title="Details">
              <KeyValueList>
                <KeyValue label="From" copy={row.mail_from || undefined}>
                  {row.mail_from || 'Empty'}
                </KeyValue>
                <KeyValue label="To" copy={row.rcpt_to}>
                  {row.rcpt_to}
                </KeyValue>
                <KeyValue label="Received">
                  {date(row.created_at)}
                  {view?.simulated && ' (simulated)'}
                </KeyValue>
                <KeyValue label="Size" mono>
                  {formatNumber(row.size)} bytes
                </KeyValue>
                <KeyValue label="Message ID" mono copy={id}>
                  {id}
                </KeyValue>
              </KeyValueList>
            </SectionCard>
            {view?.authentication && <SenderChecks checks={view.authentication} />}
            <SectionCard title="Attachments">
              {row.attachments.length ? (
                <div className={styles.downloads}>
                  {row.attachments.map((file) => (
                    <Button
                      key={file.id}
                      size="sm"
                      variant="outline"
                      leading={<Download size={16} aria-hidden="true" />}
                      onClick={() => save(`inbound/${id}/attachments/${file.id}`, file.filename)}
                    >
                      <span className={styles.download}>
                        <span>{file.filename}</span>
                        <span>{` · ${formatNumber(file.size)} bytes`}</span>
                      </span>
                    </Button>
                  ))}
                </div>
              ) : (
                <Quiet>No attachments.</Quiet>
              )}
            </SectionCard>
            <Forwards rows={row.forwards} />
          </>
        }
      >
        <SectionCard title="Content" data-tour="inbound-content">
          <Tabs defaultValue="text">
            <TabsList label="Received email content">
              <Tab value="text">Plain text</Tab>
              <Tab value="html">HTML preview</Tab>
              <Tab value="headers">Headers</Tab>
              <Tab value="attempts">Attempts</Tab>
            </TabsList>
            <TabPanel value="text">{body(false)}</TabPanel>
            <TabPanel value="html">{body(true)}</TabPanel>
            <TabPanel value="headers">
              <Source language="JSON" code={pretty(row.headers)} />
            </TabPanel>
            <TabPanel value="attempts">
              <Source language="JSON" code={pretty(row.attempts)} />
            </TabPanel>
          </Tabs>
        </SectionCard>
        <Connections
          kind="inbound"
          id={id}
          missing={{
            'webhook-delivery': {
              text: 'a webhook that listens for email.received',
              href: '/webhooks',
            },
            'inbox-thread': { text: 'a team inbox for this address', href: '/inboxes' },
            'receiving-rule': { text: 'a rule for this address', href: '/inbound#rules' },
            contact: { text: 'a contact for this sender', href: '/audience/contacts' },
          }}
        />
      </PageColumns>
      {view && (
        <>
          <ReplyDialog
            id={id}
            view={view}
            received={row.rcpt_to}
            open={replying}
            onOpenChange={setReplying}
          />
          <SimulateDialog
            open={repeating}
            onOpenChange={setRepeating}
            domains={domains.data ?? []}
            loaded={domains.data !== undefined}
            draft={{
              from: view.from,
              to: row.rcpt_to,
              subject: row.subject ?? '',
              text: view.text ?? '',
            }}
          />
        </>
      )}
    </PageBody>
  );
}

const verdicts: Record<string, { word: string; tone: Tone }> = {
  pass: { word: 'Passed', tone: 'sage' },
  fail: { word: 'Failed', tone: 'red' },
  gray: { word: 'Not set up', tone: 'neutral' },
};
function SenderChecks({ checks }: { checks: NonNullable<ReceivedView['authentication']> }) {
  if (!Object.values(checks).some((verdict) => verdicts[verdict])) return null;
  return (
    <SectionCard
      title="Sender checks"
      description="Whether the sender’s domain vouches for this email. All three passed means the address is real."
    >
      <KeyValueList>
        {(['spf', 'dkim', 'dmarc'] as const).map((name) => {
          const { word, tone } = verdicts[checks[name]] ?? { word: 'Not checked', tone: 'neutral' };
          return (
            <KeyValue key={name} label={name.toUpperCase()}>
              <Badge tone={tone}>{word}</Badge>
            </KeyValue>
          );
        })}
      </KeyValueList>
    </SectionCard>
  );
}

function Forwards({ rows }: { rows: InboundRow['forwards'] }) {
  if (!rows.length)
    return (
      <SectionCard title="Forwarding history">
        <Quiet>No forwarding attempts for this message.</Quiet>
      </SectionCard>
    );
  return (
    <DataList title="Forwarding history">
      {rows.map((forward) => (
        <DataListItem
          key={forward.id}
          title={
            forward.message_id ? (
              <TextLink href={hrefOf('email', { id: forward.message_id })}>
                View outgoing email
              </TextLink>
            ) : (
              (forward.error ?? 'Not forwarded')
            )
          }
          detail={
            <TextLink variant="quiet" href={hrefOf('receiving-rule', { id: forward.rule_id })}>
              The rule that did it
            </TextLink>
          }
          status={
            <Badge tone={forwardTones[forward.status] ?? 'blue'}>{words(forward.status)}</Badge>
          }
        />
      ))}
    </DataList>
  );
}

function InboundBody({ id, html }: { id: string; html: boolean }) {
  const query = useApi<{ text: string; html: string }>(`inbound/${id}/body`);
  if (query.isPending) return <Waiting>Loading the message…</Waiting>;
  if (!query.data)
    return (
      <ProblemBanner
        title="The message could not be loaded"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  const selected = (html ? query.data.html : query.data.text) || '';
  return (
    <div className={styles.fields}>
      {selected.length > EMAIL_PREVIEW_CHAR_LIMIT && (
        <Banner tone="neutral">
          This preview is shortened. Download original MIME to read the full message.
        </Banner>
      )}
      {html ? (
        <EmailFrame title="Received HTML preview" document={emailPreview(selected)} />
      ) : (
        <PlainText>{selected.slice(0, EMAIL_PREVIEW_CHAR_LIMIT) || 'No plain text body'}</PlainText>
      )}
    </div>
  );
}

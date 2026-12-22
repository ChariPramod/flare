'use client';
import { Download, FlaskConical, Plus, Reply } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, date, notifyAuthenticationRequired, pretty, useApi } from '../lib/api';
import { browserTransfer, downloadFilename, responseJson } from '../lib/browser-transfers';
import { emailPreview, EMAIL_PREVIEW_CHAR_LIMIT } from '../lib/email-preview';
import type { ReceivedView } from '../lib/receiving';
import { Badge, StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DataList, DataListItem } from './ds/data-list';
import { TableTitle } from './ds/data-table';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { formatNumber } from './ds/motion';
import { PageHeader } from './ds/page-header';
import { PageBody, PageColumns, PageSection, SectionCard } from './ds/page-layout';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { TextLink } from './ds/text-link';
import { PageTrail } from './page-trail';
import { ReplyDialog, SimulateDialog } from './received-actions';
import { AddRule, ReceivingRules } from './receiving-rules';
import {
  ListTable,
  readPage,
  ServerPages,
  useArrivals,
  writeAddress,
  type ListColumn,
} from './sending-list';
import {
  DetailSkeleton,
  EmailFrame,
  NotFound,
  PlainText,
  ProblemBanner,
  Quiet,
  ReadOnly,
  Source,
  Waiting,
  When,
  words,
} from './sending-parts';
import styles from './sending.module.css';

type InboundRow = {
  id: string;
  domain_id: string;
  mail_from: string;
  rcpt_to: string;
  subject: string;
  status: string;
  size: number;
  error: string | null;
  created_at: string;
  headers: unknown;
  attachments: { id: string; filename: string; size: number }[];
  attempts: unknown[];
  forwards: { id: string; status: string; message_id: string | null; error: string | null }[];
};
type ReceivingDomain = { id: string; name: string; receiving: boolean };
const pageSize = 50;
const inboundTones: Record<string, Tone> = { parsed: 'sage', failed: 'red' };
const forwardTones: Record<string, Tone> = { failed: 'red', skipped: 'neutral', sent: 'sage' };
const inboundId = ({ id }: { id: string }) => id;
const inboundName = (row: InboundRow) =>
  row.subject ||
  (row.status === 'parsed'
    ? '(No subject)'
    : row.status === 'failed'
      ? '(Unparsed message)'
      : 'Awaiting parsing');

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

export function InboundPage({ id, writable }: { id?: string; writable: boolean }) {
  return id ? (
    <InboundDetail key={id} id={id} writable={writable} />
  ) : (
    <InboundList writable={writable} />
  );
}

const inboundColumns: ListColumn<InboundRow>[] = [
  {
    id: 'subject',
    header: 'Subject',
    sortable: true,
    read: inboundName,
    cell: (row) => <TableTitle title={inboundName(row)} />,
  },
  {
    id: 'mail_from',
    header: 'Envelope sender',
    width: 210,
    sortable: true,
    read: (row) => row.mail_from,
    cell: (row) => <span title={row.mail_from}>{row.mail_from || '—'}</span>,
  },
  {
    id: 'rcpt_to',
    header: 'Envelope recipient',
    width: 210,
    sortable: true,
    read: (row) => row.rcpt_to,
    cell: (row) => <span title={row.rcpt_to}>{row.rcpt_to}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    sortable: true,
    read: (row) => row.status,
    cell: (row) => (
      <StatusPill tone={inboundTones[row.status] ?? 'blue'}>{words(row.status)}</StatusPill>
    ),
  },
  {
    id: 'created_at',
    header: 'Received',
    width: 160,
    sortable: true,
    firstSort: 'descending',
    read: (row) => Date.parse(row.created_at),
    cell: (row) => <When at={row.created_at} />,
  },
];

function InboundList({ writable }: { writable: boolean }) {
  const page = readPage(useSearchParams().get('page') ?? '');
  const [adding, setAdding] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const domains = useApi<ReceivingDomain[]>('domains');
  const receiving = domains.data?.filter((domain) => domain.receiving) ?? [];
  return (
    <PageBody>
      <PageHeader
        title="Received email"
        description="Mail received by your domains. Inspect its contents, envelope and forwarding history."
        actions={
          writable
            ? [
                {
                  label: 'Add forwarding rule',
                  icon: <Plus size={16} aria-hidden="true" />,
                  onSelect: () => setAdding(true),
                },
                {
                  label: 'Simulate email',
                  icon: <FlaskConical size={16} aria-hidden="true" />,
                  onSelect: () => setSimulating(true),
                },
              ]
            : []
        }
      />
      {!writable && (
        <ReadOnly>
          You can read received email and its forwarding rules. Changing a rule needs the editor,
          admin or owner role.
        </ReadOnly>
      )}
      <ProblemBanner
        title="Receiving domains could not be loaded"
        error={domains.error}
        busy={domains.isFetching}
        onRetry={() => void domains.refetch()}
      />
      <ReceivedTable key={page} page={page} receiving={receiving.length > 0} />
      <Quiet>
        Looking for notifications inside your product? Open a subscriber’s In-app Inbox instead.
      </Quiet>
      <PageSection
        title="Forwarding rules"
        description="Choose where received mail goes next: to other addresses, or to a webhook."
      >
        <ReceivingRules writable={writable} onAdd={() => setAdding(true)} />
      </PageSection>
      <AddRule
        open={adding}
        onOpenChange={setAdding}
        domains={receiving}
        loaded={domains.data !== undefined}
      />
      <SimulateDialog
        open={simulating}
        onOpenChange={setSimulating}
        domains={domains.data ?? []}
        loaded={domains.data !== undefined}
      />
    </PageBody>
  );
}

function ReceivedTable({ page, receiving }: { page: number; receiving: boolean }) {
  const query = useApi<{ data: InboundRow[] }>(`inbound?page=${page}`, 5000);
  const rows = query.data?.data;
  const arrived = useArrivals(rows, inboundId);
  const full = (rows?.length ?? 0) >= pageSize;
  const go = (next: number) => writeAddress('', { page: next > 1 ? String(next) : '' }, 'push');
  return (
    <ListTable
      label="Received email"
      noun="messages"
      query={query}
      rows={rows}
      columns={inboundColumns}
      rowId={inboundId}
      rowName={inboundName}
      rowHref={(row) => `/inbound/${row.id}`}
      arrived={arrived}
      searchLabel="Search this page…"
      searchText={(row) =>
        `${inboundName(row)} ${row.mail_from} ${row.rcpt_to} ${words(row.status)}`
      }
      paged={false}
      empty={
        page > 1 ? (
          <EmptyState
            picture={<EmptyPicture name="search" />}
            title="This page is empty"
            action={
              <Button size="sm" variant="outline" onClick={() => go(1)}>
                Go to the first page
              </Button>
            }
          >
            There are no older messages.
          </EmptyState>
        ) : (
          <EmptyState
            picture={<EmptyPicture name="campaigns" />}
            title="No received email yet"
            action={
              !receiving && (
                <Button size="sm" variant="outline" href="/domains">
                  Open domains
                </Button>
              )
            }
          >
            {receiving
              ? 'Send a message to an address on a receiving domain. It appears here within seconds.'
              : 'Turn on receiving for a domain and publish its MX record, then its mail arrives here.'}
          </EmptyState>
        )
      }
      footer={
        (page > 1 || full) && (
          <ServerPages
            label="Received email pages"
            previous="Previous received messages"
            next="Next received messages"
            onPrevious={page > 1 ? () => go(page - 1) : undefined}
            onNext={full && !query.error ? () => go(page + 1) : undefined}
          >
            Page {page} · Up to {pageSize} messages per page
          </ServerPages>
        )
      }
    />
  );
}

function InboundDetail({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<InboundRow>(`inbound/${id}`, 5000);
  const view = useApi<ReceivedView>(`platform/emails/receiving/${id}`).data;
  const [replying, setReplying] = useState(false);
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
  const title = row.subject || 'Inbound message';
  const answerable = writable && view && row.status === 'parsed' && row.mail_from;
  const suspect = view?.spam && ['suspicious', 'spam'].includes(view.spam.verdict);
  const body = (html: boolean) =>
    row.status === 'parsed' ? (
      <InboundBody id={id} html={html} />
    ) : (
      <EmptyState
        size="compact"
        title={
          row.status === 'failed' ? 'Message could not be parsed' : 'Message is being processed'
        }
      >
        The original MIME remains available. Check parsing attempts for processing details.
      </EmptyState>
    );
  return (
    <PageBody>
      <PageTrail items={[{ label: title }]} />
      <PageHeader
        title={title}
        status={
          <StatusPill tone={inboundTones[row.status] ?? 'blue'}>{words(row.status)}</StatusPill>
        }
        description={`${row.mail_from || 'Empty envelope sender'} → ${row.rcpt_to}`}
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
          {
            label: 'Download original MIME',
            icon: <Download size={16} aria-hidden="true" />,
            onSelect: () => save(`inbound/${id}/raw`, `${id}.eml`),
          },
        ]}
      />
      <ProblemBanner title="The download failed" error={error} />
      <ProblemBanner
        title="Refresh failed, showing the last loaded version"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
      <ProblemBanner title="This message has a processing error" error={row.error} />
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
            <SectionCard title="Envelope">
              <KeyValueList>
                <KeyValue label="Sender" copy={row.mail_from || undefined}>
                  {row.mail_from || 'Empty'}
                </KeyValue>
                <KeyValue label="Recipient" copy={row.rcpt_to}>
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
            {row.forwards.length ? (
              <DataList title="Forwarding history">
                {row.forwards.map((forward) => (
                  <DataListItem
                    key={forward.id}
                    title={
                      forward.message_id ? (
                        <TextLink href={`/emails/${forward.message_id}`}>
                          View outgoing email
                        </TextLink>
                      ) : (
                        (forward.error ?? 'Not forwarded')
                      )
                    }
                    status={
                      <Badge tone={forwardTones[forward.status] ?? 'blue'}>
                        {words(forward.status)}
                      </Badge>
                    }
                  />
                ))}
              </DataList>
            ) : (
              <SectionCard title="Forwarding history">
                <Quiet>No forwarding attempts for this message.</Quiet>
              </SectionCard>
            )}
          </>
        }
      >
        <SectionCard title="Content">
          <Tabs defaultValue="text">
            <TabsList label="Received email content">
              <Tab value="text">Plain text</Tab>
              <Tab value="html">HTML preview</Tab>
              <Tab value="headers">Headers</Tab>
              <Tab value="attempts">Parsing attempts</Tab>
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
      </PageColumns>
      {view && (
        <ReplyDialog
          id={id}
          view={view}
          received={row.rcpt_to}
          open={replying}
          onOpenChange={setReplying}
        />
      )}
    </PageBody>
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

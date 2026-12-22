'use client';
import { Download, Plus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, date, notifyAuthenticationRequired, pretty, useAction, useApi } from '../lib/api';
import { browserTransfer, downloadFilename, responseJson } from '../lib/browser-transfers';
import { emailPreview, EMAIL_PREVIEW_CHAR_LIMIT } from '../lib/email-preview';
import { Badge, StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DataList, DataListItem } from './ds/data-list';
import { TableTitle } from './ds/data-table';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { formatNumber } from './ds/motion';
import { PageHeader } from './ds/page-header';
import { PageBody, PageColumns, PageSection, SectionCard } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { Switch } from './ds/switch';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { TagInput } from './ds/tag-input';
import { emailProblem } from './ds/tags';
import { Field, Input } from './ds/text-field';
import { TextLink } from './ds/text-link';
import { PageTrail } from './page-trail';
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
type Rule = {
  id: string;
  domain_id: string;
  recipient: string | null;
  sender: string;
  destinations: string[];
  enabled: boolean;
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
  return id ? <InboundDetail key={id} id={id} /> : <InboundList writable={writable} />;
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
        description="Choose which received addresses forward through a verified sender."
      >
        <Rules writable={writable} onAdd={() => setAdding(true)} />
      </PageSection>
      <AddRule
        open={adding}
        onOpenChange={setAdding}
        domains={receiving}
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

function Rules({ writable, onAdd }: { writable: boolean; onAdd: () => void }) {
  const query = useApi<Rule[]>('forwarding-rules');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<unknown>();
  const change = async (rule: Rule) => {
    setBusy(rule.id);
    setError(undefined);
    try {
      await api(`forwarding-rules/${rule.id}`, 'PUT', {
        domain_id: rule.domain_id,
        recipient: rule.recipient,
        sender: rule.sender,
        destinations: rule.destinations,
        enabled: !rule.enabled,
      });
      await query.refetch();
    } catch (problem) {
      setError(problem);
    } finally {
      setBusy('');
    }
  };
  const recipient = (rule: Rule) => rule.recipient ?? 'All domain recipients';
  const columns: ListColumn<Rule>[] = [
    {
      id: 'recipient',
      header: 'Recipient',
      sortable: true,
      read: recipient,
      cell: (rule) => <TableTitle title={recipient(rule)} />,
    },
    {
      id: 'sender',
      header: 'Forward as',
      width: 230,
      sortable: true,
      read: (rule) => rule.sender,
      cell: (rule) => <span title={rule.sender}>{rule.sender}</span>,
    },
    {
      id: 'destinations',
      header: 'Destinations',
      width: 280,
      sortable: true,
      read: (rule) => rule.destinations.join(', '),
      cell: (rule) => (
        <span title={rule.destinations.join(', ')}>{rule.destinations.join(', ')}</span>
      ),
    },
    {
      id: 'enabled',
      header: 'State',
      width: 130,
      sortable: true,
      read: (rule) => (rule.enabled ? 'Enabled' : 'Disabled'),
      cell: (rule) => (
        <span className={styles.state}>
          {writable && (
            <Switch
              size="sm"
              aria-label={`Forward ${recipient(rule)}`}
              checked={rule.enabled}
              disabled={busy === rule.id}
              onCheckedChange={() => void change(rule)}
            />
          )}
          {rule.enabled ? 'Enabled' : 'Disabled'}
        </span>
      ),
    },
  ];
  return (
    <>
      <ProblemBanner title="The rule was not changed" error={error} />
      <ListTable
        label="Forwarding rules"
        noun="rules"
        query={query}
        rows={query.data}
        columns={columns}
        rowId={inboundId}
        rowName={recipient}
        prefix="forwarding"
        shortcut={null}
        searchLabel="Search forwarding rules…"
        searchText={(rule) => `${recipient(rule)} ${rule.sender} ${rule.destinations.join(' ')}`}
        empty={
          <EmptyState
            picture={<EmptyPicture name="domains" />}
            title="No forwarding rule yet"
            action={
              writable && (
                <Button size="sm" variant="outline" onClick={onAdd}>
                  Add your first rule
                </Button>
              )
            }
          >
            A rule sends a copy of received mail to the addresses you choose.
          </EmptyState>
        }
      />
    </>
  );
}

function AddRule({
  open,
  onOpenChange,
  domains,
  loaded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  domains: ReceivingDomain[];
  loaded: boolean;
}) {
  const [pending, setPending] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent>
        <RuleForm
          domains={domains}
          loaded={loaded}
          onPending={setPending}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function RuleForm({
  domains,
  loaded,
  onPending,
  onDone,
}: {
  domains: ReceivingDomain[];
  loaded: boolean;
  onPending: (pending: boolean) => void;
  onDone: () => void;
}) {
  const create = useAction('forwarding-rules', 'POST', false, {
    successMessage: 'Forwarding rule created',
  });
  const [chosen, setChosen] = useState('');
  const [recipient, setRecipient] = useState('');
  const [sender, setSender] = useState('');
  const [destinations, setDestinations] = useState<string[]>([]);
  const [problems, setProblems] = useState({ recipient: '', sender: '', destinations: '' });
  const domain = chosen || domains[0]?.id;
  const sentence = (problem: string | null) => (problem ? `${problem}.` : '');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending || !domain) return;
    const found = {
      recipient: recipient.trim() ? sentence(emailProblem(recipient.trim())) : '',
      sender: sentence(sender.trim() ? emailProblem(sender.trim()) : 'Enter a verified sender'),
      destinations: !destinations.length
        ? 'Add at least one address.'
        : destinations.some(emailProblem)
          ? 'Correct the addresses in red.'
          : '',
    };
    setProblems(found);
    if (Object.values(found).some(Boolean)) return;
    onPending(true);
    try {
      await create.mutateAsync({
        domain_id: domain,
        recipient: recipient.trim() || null,
        sender: sender.trim(),
        destinations,
        enabled: true,
      });
      onDone();
    } catch {
      return;
    } finally {
      onPending(false);
    }
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title="Add forwarding rule"
        description="Forward through a verified sender. Automatic messages and forwarding loops are skipped."
        closeDisabled={create.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          {loaded && !domains.length && (
            <Banner
              tone="amber"
              title="No domain receives email yet"
              action={
                <Button size="sm" variant="outline" href="/domains">
                  Open domains
                </Button>
              }
            >
              Enable receiving on a domain before adding a rule.
            </Banner>
          )}
          <Field label="Receiving domain">
            <Select value={domain ?? ''} disabled={!domains.length} onValueChange={setChosen}>
              {domains.map(({ id, name }) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Field label="Recipient (blank for all)" error={problems.recipient}>
            <Input
              name="recipient"
              type="email"
              autoComplete="off"
              value={recipient}
              onChange={(event) => setRecipient(event.target.value)}
            />
          </Field>
          <Field label="Verified forwarding sender" error={problems.sender}>
            <Input
              name="sender"
              type="email"
              autoComplete="off"
              value={sender}
              onChange={(event) => setSender(event.target.value)}
            />
          </Field>
          <Field label="Destinations" error={problems.destinations}>
            <TagInput label="Destinations" values={destinations} onValuesChange={setDestinations} />
          </Field>
          <ProblemBanner title="The rule was not created" error={create.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={create.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={create.isPending} disabled={!domain}>
          Create rule
        </Button>
      </DialogFooter>
    </form>
  );
}

function InboundDetail({ id }: { id: string }) {
  const query = useApi<InboundRow>(`inbound/${id}`, 5000);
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
                <KeyValue label="Received">{date(row.created_at)}</KeyValue>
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

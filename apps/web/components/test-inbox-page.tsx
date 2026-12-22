'use client';
import { Inbox, Trash2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { date, isMissing, pretty, useAction, useApi } from '../lib/api';
import type { DeliverySettings } from './delivery-mode';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { CopyButton } from './ds/copy-button';
import { TableTitle, type TableColumn } from './ds/data-table';
import { ConfirmDialog } from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { PageHeader } from './ds/page-header';
import { PageBody, PageColumns, SectionCard } from './ds/page-layout';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { Input } from './ds/text-field';
import { TextLink } from './ds/text-link';
import { PageTrail } from './page-trail';
import { CursorList, cursorSize, writeAddress, type CursorPage } from './sending-list';
import {
  DeliveryPill,
  DetailSkeleton,
  EmailFrame,
  EngineMissing,
  lockedEmail,
  NotFound,
  PlainText,
  Quiet,
  ReadOnly,
  Source,
  When,
  WithCode,
} from './sending-parts';
import styles from './sending.module.css';

type TestEmail = {
  id: string;
  from: string;
  to: string[];
  subject: string | null;
  created_at: string;
  status: string;
};
type TestEmailDetails = TestEmail & {
  cc: string[] | null;
  reply_to: string[] | null;
  headers: Record<string, string> | null;
  html: string | null;
  text: string | null;
  links: { url: string; text: string | null }[];
  codes: string[];
  attachments: { id: string; filename: string | null }[];
};
const columns: TableColumn<TestEmail>[] = [
  {
    id: 'subject',
    header: 'Subject',
    cell: (email) => (
      <TableTitle title={email.subject || '(No subject)'} detail={`To ${email.to.join(', ')}`} />
    ),
  },
  {
    id: 'from',
    header: 'From',
    width: 260,
    cell: (email) => <span title={email.from}>{email.from}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 180,
    cell: (email) => <DeliveryPill status={email.status} />,
  },
  {
    id: 'created_at',
    header: 'Captured',
    width: 160,
    cell: (email) => <When at={email.created_at} />,
  },
];

export function TestInboxPage({ id, writable }: { id?: string; writable: boolean }) {
  return id ? <TestEmailDetail key={id} id={id} /> : <TestInbox writable={writable} />;
}

function ModeBanner() {
  const { data } = useApi<DeliverySettings>('platform/settings');
  if (!data) return null;
  const capture = data.delivery_mode === 'capture';
  return (
    <Banner
      tone={capture ? 'blue' : 'amber'}
      icon={<Inbox size={18} />}
      title={
        capture
          ? 'This environment keeps every email here and sends nothing'
          : 'This environment sends real email, so your emails do not appear here'
      }
      action={
        <Button size="sm" variant="outline" href="/settings">
          Change the delivery mode
        </Button>
      }
    >
      <WithCode
        text={
          capture
            ? 'In automated tests, call `GET /test-inbox/wait` with the recipient’s address to receive the email as soon as it arrives.'
            : 'Switch it to capture to test without reaching anyone. Emails to simulator addresses are always kept here.'
        }
      />
    </Banner>
  );
}

function TestInbox({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const to = params.get('to') ?? '';
  const subject = params.get('subject') ?? '';
  const after = params.get('after') ?? '';
  const [clearing, setClearing] = useState(false);
  const show = (values: { to?: string; subject?: string; after?: string }) =>
    writeAddress('', { to: '', subject: '', after: '', ...values }, 'push');
  const query = useApi<CursorPage<TestEmail>>(
    `platform/test-inbox?${new URLSearchParams({
      limit: String(cursorSize),
      ...(to && { to }),
      ...(subject && { subject }),
      ...(after && { after }),
    })}`,
    5000,
    true,
  );
  const clear = useAction('platform/test-inbox', 'DELETE', false, {
    successMessage: 'Test inbox cleared',
  });
  const missing = isMissing(query.error);
  const emails = query.data?.data ?? [];
  return (
    <PageBody>
      <PageHeader
        title="Test inbox"
        description="Emails your application sent while testing. None of them reached a real mailbox."
        actions={
          writable && !missing && emails.length
            ? [
                {
                  label: 'Clear inbox',
                  icon: <Trash2 size={16} aria-hidden="true" />,
                  danger: true,
                  onSelect: () => setClearing(true),
                },
              ]
            : []
        }
      />
      {missing ? (
        <EngineMissing />
      ) : (
        <>
          {!writable && (
            <ReadOnly>
              You can open every captured email. Clearing the inbox needs the editor, admin or owner
              role.
            </ReadOnly>
          )}
          <ModeBanner />
          <CursorList
            label="Captured emails"
            noun="emails"
            query={query}
            place={`${to}/${subject}/${after}`}
            after={after}
            onTurn={(next) => show({ to, subject, after: next })}
            filtered={Boolean(to || subject)}
            columns={columns}
            rowName={(email) => email.subject || '(No subject)'}
            rowHref={(email) => `/test-inbox/${email.id}`}
            toolbar={
              <SearchForm key={`${to}/${subject}`} to={to} subject={subject} onSearch={show} />
            }
            nothingFound={
              <EmptyState
                kind="no-results"
                picture={<EmptyPicture name="search" />}
                title="No matching emails"
                action={
                  <Button size="sm" variant="outline" onClick={() => show({})}>
                    Show every email
                  </Button>
                }
              >
                Check the address, or search with fewer words of the subject.
              </EmptyState>
            }
            empty={
              <EmptyState
                picture={<EmptyPicture name="campaigns" />}
                title="No captured emails"
                action={
                  <Button size="sm" variant="outline" href="/api-keys">
                    Open API keys
                  </Button>
                }
              >
                Send an email with an API key of this environment. It appears here within seconds.
              </EmptyState>
            }
          />
        </>
      )}
      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        title="Clear the test inbox?"
        description="Every email in this environment’s test inbox disappears for the whole team."
        confirmLabel="Clear inbox"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await clear.mutateAsync({});
          show({ to, subject });
        }}
      />
    </PageBody>
  );
}

function SearchForm({
  to,
  subject,
  onSearch,
}: {
  to: string;
  subject: string;
  onSearch: (values: { to?: string; subject?: string }) => void;
}) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    onSearch({
      to: String(values.get('to')).trim(),
      subject: String(values.get('subject')).trim(),
    });
  };
  return (
    <form role="search" className={styles.search} onSubmit={submit}>
      <Input
        size="sm"
        tone="surface"
        name="to"
        type="email"
        autoComplete="off"
        aria-label="Recipient"
        placeholder="Recipient address"
        defaultValue={to}
      />
      <Input
        size="sm"
        tone="surface"
        name="subject"
        autoComplete="off"
        aria-label="Subject contains"
        placeholder="Subject contains"
        defaultValue={subject}
      />
      <Button type="submit" size="sm" variant="outline">
        Search
      </Button>
      {(to || subject) && (
        <Button size="sm" variant="ghost" onClick={() => onSearch({})}>
          Show all
        </Button>
      )}
    </form>
  );
}

function TestEmailDetail({ id }: { id: string }) {
  const query = useApi<TestEmailDetails>(`platform/test-inbox/${id}`);
  if (query.isPending) return <DetailSkeleton label="Loading the captured email" />;
  const email = query.data;
  if (!email)
    return (
      <PageBody>
        <PageHeader title="Test email" />
        <NotFound
          title="This captured email could not be loaded"
          error={query.error}
          back={{ label: 'Test inbox', href: '/test-inbox' }}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </PageBody>
    );
  const title = email.subject || '(No subject)';
  return (
    <PageBody>
      <PageTrail items={[{ label: title }]} />
      <PageHeader
        title={title}
        status={<DeliveryPill status={email.status} />}
        description={`To ${email.to.join(', ')}`}
        actions={[{ label: 'See the full timeline', href: `/emails/${id}` }]}
      />
      <PageColumns
        asideLabel="Captured email details"
        aside={
          <>
            <SectionCard title="Codes">
              {email.codes.length ? (
                <ul className={styles.codes}>
                  {email.codes.map((code) => (
                    <li key={code}>
                      <code>{code}</code>
                      <CopyButton value={code} label={`Copy code ${code}`} size="sm" />
                    </li>
                  ))}
                </ul>
              ) : (
                <Quiet>Flare found no sign-in or verification code.</Quiet>
              )}
            </SectionCard>
            <SectionCard title="Links">
              {email.links.length ? (
                <ul className={styles.links}>
                  {email.links.map((link) => (
                    <li key={`${link.url}/${link.text}`}>
                      <span>
                        {link.text || 'Link'}
                        <small>
                          {/^https?:\/\//i.test(link.url) ? (
                            <TextLink external rel="noreferrer noopener" href={link.url}>
                              {link.url}
                            </TextLink>
                          ) : (
                            link.url
                          )}
                        </small>
                      </span>
                      <CopyButton
                        value={link.url}
                        label={`Copy link ${link.text || link.url}`}
                        size="sm"
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <Quiet>This email has no links.</Quiet>
              )}
            </SectionCard>
            <SectionCard title="Details">
              <KeyValueList>
                <KeyValue label="From" copy={email.from}>
                  {email.from}
                </KeyValue>
                <KeyValue label="To" copy={email.to.join(', ')}>
                  {email.to.join(', ')}
                </KeyValue>
                {email.cc?.length ? <KeyValue label="Cc">{email.cc.join(', ')}</KeyValue> : null}
                {email.reply_to?.length ? (
                  <KeyValue label="Reply to">{email.reply_to.join(', ')}</KeyValue>
                ) : null}
                <KeyValue label="Captured">{date(email.created_at)}</KeyValue>
                {email.attachments.length > 0 && (
                  <KeyValue label="Attachments">
                    {email.attachments.map((item) => item.filename ?? 'Unnamed').join(', ')}
                  </KeyValue>
                )}
                <KeyValue label="Email ID" mono copy={id}>
                  {id}
                </KeyValue>
              </KeyValueList>
            </SectionCard>
          </>
        }
      >
        <SectionCard title="Content">
          <Tabs defaultValue="preview">
            <TabsList label="Email content">
              <Tab value="preview">Preview</Tab>
              <Tab value="text">Plain text</Tab>
              <Tab value="html">HTML</Tab>
              <Tab value="headers">Headers</Tab>
            </TabsList>
            <TabPanel value="preview">
              {email.html ? (
                <EmailFrame title="Email preview" document={lockedEmail(email.html)} />
              ) : (
                <PlainText>{email.text ?? 'This email has no plain-text part.'}</PlainText>
              )}
            </TabPanel>
            <TabPanel value="text">
              <PlainText>{email.text ?? 'This email has no plain-text part.'}</PlainText>
            </TabPanel>
            <TabPanel value="html">
              <Source language="HTML" code={email.html ?? 'This email has no HTML part.'} />
            </TabPanel>
            <TabPanel value="headers">
              <Source language="JSON" code={pretty(email.headers ?? {})} />
            </TabPanel>
          </Tabs>
        </SectionCard>
      </PageColumns>
    </PageBody>
  );
}

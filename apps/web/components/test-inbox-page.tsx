'use client';
import { Code, Send, Trash2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { isMissing, useAction, useApi } from '../lib/api';
import { simulated } from '../lib/test-inbox';
import { Compose } from './compose-email';
import { Button } from './ds/button';
import { TableTitle, type TableColumn } from './ds/data-table';
import { ConfirmDialog } from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Input } from './ds/text-field';
import { CursorList, cursorSize, writeAddress, type CursorPage } from './sending-list';
import { DeliveryPill, EngineMissing, ReadOnly, When } from './sending-parts';
import { TestEmailPage, type TestEmail } from './test-email';
import { ModeBanner, PracticeAddresses, WaitDialog } from './test-inbox-help';
import styles from './sending.module.css';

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
  return id ? <TestEmailPage key={id} id={id} /> : <TestInbox writable={writable} />;
}

function TestInbox({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const to = params.get('to') ?? '';
  const subject = params.get('subject') ?? '';
  const after = params.get('after') ?? '';
  const [clearing, setClearing] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [practice, setPractice] = useState({ open: false, to: simulated[0]!.address });
  const [sender] =
    useApi<{ name: string; status: string }[]>('domains').data?.filter(
      ({ status }) => status === 'verified',
    ) ?? [];
  const send = (address: string) => setPractice({ open: true, to: address });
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
        data-tour="test-inbox-head"
        primary={
          writable && !missing
            ? {
                label: 'Send a test email',
                icon: <Send size={16} aria-hidden="true" />,
                onSelect: () => send(simulated[0]!.address),
              }
            : undefined
        }
        actions={
          missing
            ? []
            : [
                {
                  label: 'Use it in a test',
                  icon: <Code size={16} aria-hidden="true" />,
                  onSelect: () => setWaiting(true),
                },
                ...(writable && emails.length
                  ? [
                      {
                        label: 'Clear inbox',
                        icon: <Trash2 size={16} aria-hidden="true" />,
                        danger: true,
                        onSelect: () => setClearing(true),
                      },
                    ]
                  : []),
              ]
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
            tour="test-inbox-list"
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
          <PracticeAddresses writable={writable} onSend={send} />
        </>
      )}
      <WaitDialog
        open={waiting}
        onOpenChange={setWaiting}
        awaited={{ to: to || 'ada@example.com' }}
      />
      <Compose
        key={practice.to}
        open={practice.open}
        onOpenChange={(open) => setPractice((now) => ({ ...now, open }))}
        draft={{
          title: 'Send a test email',
          note: {
            title: 'Nobody receives this one',
            text: 'It goes to a practice address, so Flare keeps it here and plays the result. Use it to see how your application handles each event.',
          },
          request: {
            from: sender && `hello@${sender.name}`,
            to: [practice.to],
            subject: 'Your sign-in code',
            html: '<p>Your code is <strong>482913</strong>.</p>\n<p><a href="https://example.com/sign-in">Sign in</a></p>',
            text: 'Your code is 482913.\n\nSign in: https://example.com/sign-in',
          },
        }}
      />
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

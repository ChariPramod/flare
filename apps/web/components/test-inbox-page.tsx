'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Inbox, Trash2 } from 'lucide-react';
import { deliveryLabel, deliveryTone } from '../lib/email-status';
import { date, isMissing, pretty, useAction, useApi } from '../lib/api';
import type { DeliverySettings } from './delivery-mode';
import {
  Badge,
  Button,
  ConfirmButton,
  CopyButton,
  Empty,
  EngineMissing,
  ErrorBox,
  Loading,
  PageHeader,
  WithCode,
} from './ui';
import styles from './platform.module.css';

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

export function TestInboxPage({ id, writable }: { id?: string; writable: boolean }) {
  return id ? <TestEmailDetail id={id} /> : <TestInbox writable={writable} />;
}

function ModeBanner() {
  const { data } = useApi<DeliverySettings>('platform/settings');
  if (!data) return null;
  const capture = data.delivery_mode === 'capture';
  return (
    <div className={`info-banner ${styles.banner}`}>
      <Inbox size={18} aria-hidden="true" />
      <div>
        <strong>
          {capture
            ? 'This environment keeps every email here and sends nothing'
            : 'This environment sends real email, so your emails do not appear here'}
        </strong>
        <p>
          <WithCode
            text={
              capture
                ? 'In automated tests, call `GET /test-inbox/wait` with the recipient’s address to receive the email as soon as it arrives.'
                : 'Switch it to capture to test without reaching anyone. Emails to simulator addresses are always kept here.'
            }
          />{' '}
          <Link className={styles.link} href="/settings">
            Change the delivery mode
          </Link>
        </p>
      </div>
    </div>
  );
}

function TestInbox({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const to = params.get('to') ?? '';
  const subject = params.get('subject') ?? '';
  const after = params.get('after') ?? '';
  const show = (values: Record<string, string>) =>
    window.history.pushState(
      null,
      '',
      `?${new URLSearchParams(Object.entries(values).filter(([, value]) => value))}`,
    );
  const query = useApi<{ has_more: boolean; data: TestEmail[] }>(
    `platform/test-inbox?${new URLSearchParams({
      limit: '25',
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
  const last = emails.at(-1);
  return (
    <>
      <PageHeader
        title="Test inbox"
        description="Emails your application sent while testing. None of them reached a real mailbox."
        actions={
          !missing && (
            <ConfirmButton
              className="danger"
              disabled={!writable || !emails.length}
              title="Clear the test inbox?"
              description="Every email in this environment’s test inbox disappears for the whole team."
              onConfirm={async () => {
                await clear.mutateAsync({});
                show({ to, subject });
              }}
            >
              <Trash2 size={14} aria-hidden="true" />
              Clear inbox
            </ConfirmButton>
          )
        }
      />
      {missing ? (
        <EngineMissing />
      ) : (
        <div className={styles.stack}>
          <ModeBanner />
          <form
            key={`${to}/${subject}`}
            className={styles.filters}
            onSubmit={(event) => {
              event.preventDefault();
              const values = new FormData(event.currentTarget);
              show({
                to: String(values.get('to')).trim(),
                subject: String(values.get('subject')).trim(),
              });
            }}
          >
            <input
              name="to"
              type="email"
              aria-label="Recipient"
              placeholder="Recipient address"
              defaultValue={to}
            />
            <input
              name="subject"
              aria-label="Subject contains"
              placeholder="Subject contains"
              defaultValue={subject}
            />
            <Button>Search</Button>
            {(to || subject) && (
              <Button type="button" onClick={() => show({})}>
                Show all
              </Button>
            )}
          </form>
          <section className="panel" aria-label="Captured emails">
            <ErrorBox error={query.error} />
            {query.isPending ? (
              <Loading />
            ) : emails.length ? (
              <ul className={styles.list}>
                {emails.map((email) => (
                  <li key={email.id}>
                    <div className={styles.row}>
                      <Link className="strong" href={`/test-inbox/${email.id}`}>
                        {email.subject || '(No subject)'}
                      </Link>
                      <Badge tone={deliveryTone(email.status)}>{deliveryLabel(email.status)}</Badge>
                    </div>
                    <p className={styles.note}>
                      To {email.to.join(', ')} · {date(email.created_at)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              !query.error && (
                <Empty title={to || subject ? 'No matching emails' : 'No captured emails'}>
                  {to || subject
                    ? 'Check the address, or search with fewer words of the subject.'
                    : 'Send an email with an API key of this environment. It appears here within seconds.'}
                </Empty>
              )
            )}
          </section>
          {(after || query.data?.has_more) && (
            <div className="actions">
              <Button className="compact" disabled={!after} onClick={() => show({ to, subject })}>
                Newest
              </Button>
              <Button
                className="compact"
                disabled={!query.data?.has_more}
                onClick={() => show({ to, subject, after: last!.id })}
              >
                Older
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

const views = [
  ['preview', 'Preview'],
  ['text', 'Plain text'],
  ['html', 'HTML'],
  ['headers', 'Headers'],
] as const;

function TestEmailDetail({ id }: { id: string }) {
  const query = useApi<TestEmailDetails>(`platform/test-inbox/${id}`);
  const [view, setView] = useState<(typeof views)[number][0]>('preview');
  if (query.isPending) return <Loading />;
  const email = query.data;
  return (
    <>
      <Link href="/test-inbox" className="back-link">
        ← Test inbox
      </Link>
      <PageHeader
        title={email ? email.subject || '(No subject)' : 'Test email'}
        description={id}
        actions={
          email && <Badge tone={deliveryTone(email.status)}>{deliveryLabel(email.status)}</Badge>
        }
      />
      <ErrorBox error={query.error} />
      {email && (
        <div className="detail-grid">
          <div className={styles.stack}>
            <section className="panel">
              <h2>Codes</h2>
              {email.codes.length ? (
                email.codes.map((code) => (
                  <div className={styles.copyable} key={code}>
                    <code className={styles.code}>{code}</code>
                    <div>
                      <CopyButton value={code} label={`Copy code ${code}`} />
                    </div>
                  </div>
                ))
              ) : (
                <p className={styles.note}>Flare found no sign-in or verification code.</p>
              )}
              <h2 className="section-title">Links</h2>
              {email.links.length ? (
                email.links.map((link) => (
                  <div className={styles.copyable} key={`${link.url}/${link.text}`}>
                    <div>
                      {link.text || 'Link'}
                      <small>
                        {/^https?:\/\//i.test(link.url) ? (
                          <a
                            className={styles.link}
                            href={link.url}
                            target="_blank"
                            rel="noreferrer noopener"
                          >
                            {link.url}
                          </a>
                        ) : (
                          link.url
                        )}
                      </small>
                    </div>
                    <div>
                      <CopyButton value={link.url} label={`Copy link ${link.text || link.url}`} />
                    </div>
                  </div>
                ))
              ) : (
                <p className={styles.note}>This email has no links.</p>
              )}
            </section>
            <section className="panel">
              <h2>Details</h2>
              <dl>
                {[
                  ['From', email.from],
                  ['To', email.to.join(', ')],
                  ['Cc', email.cc?.join(', ')],
                  ['Reply to', email.reply_to?.join(', ')],
                  ['Captured', date(email.created_at)],
                  [
                    'Attachments',
                    email.attachments.map((item) => item.filename ?? 'Unnamed').join(', '),
                  ],
                ]
                  .filter(([, value]) => value)
                  .map(([name, value]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
              </dl>
              <Link className={styles.link} href={`/emails/${id}`}>
                See the full timeline
              </Link>
            </section>
          </div>
          <section className="panel">
            <div className="section-tabs" role="group" aria-label="Email content">
              {views.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={view === value ? 'selected' : ''}
                  aria-pressed={view === value}
                  onClick={() => setView(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            {view === 'headers' ? (
              <pre className={styles.source}>{pretty(email.headers ?? {})}</pre>
            ) : view === 'html' ? (
              <pre className={styles.source}>{email.html ?? 'This email has no HTML part.'}</pre>
            ) : view === 'preview' && email.html ? (
              <iframe
                title="Email preview"
                className="email-preview"
                sandbox=""
                srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">${email.html}`}
              />
            ) : (
              <pre className="text-preview">
                {email.text ?? 'This email has no plain-text part.'}
              </pre>
            )}
          </section>
        </div>
      )}
    </>
  );
}

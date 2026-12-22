'use client';
import { Code } from 'lucide-react';
import { useState } from 'react';
import { date, pretty, useApi } from '../lib/api';
import { Connections } from './connections';
import { CopyButton } from './ds/copy-button';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { PageHeader } from './ds/page-header';
import { PageBody, PageColumns, SectionCard } from './ds/page-layout';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { TextLink } from './ds/text-link';
import { PageTrail } from './page-trail';
import {
  DeliveryPill,
  DetailSkeleton,
  EmailFrame,
  lockedEmail,
  NotFound,
  PlainText,
  Quiet,
  Source,
} from './sending-parts';
import { WaitDialog } from './test-inbox-help';
import styles from './sending.module.css';

export type TestEmail = {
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
export function TestEmailPage({ id }: { id: string }) {
  const query = useApi<TestEmailDetails>(`platform/test-inbox/${id}`);
  const [waiting, setWaiting] = useState(false);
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
        actions={[
          {
            label: 'Wait for it in a test',
            icon: <Code size={16} aria-hidden="true" />,
            onSelect: () => setWaiting(true),
          },
          { label: 'See the full timeline', href: `/emails/${id}` },
        ]}
        data-tour="test-inbox-actions"
      />
      <PageColumns
        asideLabel="Captured email details"
        aside={
          <>
            <SectionCard title="Codes" data-tour="test-inbox-codes">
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
        <SectionCard title="Content" data-tour="test-inbox-content">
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
        <Connections kind="email" id={id} />
      </PageColumns>
      <WaitDialog
        open={waiting}
        onOpenChange={setWaiting}
        awaited={{
          to: email.to[0] ?? 'ada@example.com',
          subject: email.subject,
          code: email.codes.length > 0,
          link: email.links.find(({ text }) => text)?.text ?? undefined,
        }}
      />
    </PageBody>
  );
}

'use client';
import { RotateCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, date, duration, pretty, useApi } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { DrawerBody, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { PageHeader } from '../ds/page-header';
import { PageBody, SectionCard } from '../ds/page-layout';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import { ReadError, withCode } from '../monitoring/parts';
import { PageTrail } from '../page-trail';
import { NotFound } from '../sending-parts';
import { LinkedTo } from './linked-to';
import { hasCode, LogCode } from './log-code';
import { explainLog } from './log-help';
import { StatusCode } from './log-parts';
import { ReplayDialog, type LogDetail } from './log-replay';
import styles from './operations.module.css';
import { canReplay } from './replay-data';

const useLog = (id: string) => useApi<LogDetail>(`platform/logs/${encodeURIComponent(id)}`);
const nameOf = (log?: LogDetail) => (log ? `${log.method} ${log.endpoint}` : 'Request');
const about = 'What was asked, and what Flare answered.';
const replayable = (log: LogDetail) =>
  canReplay({ endpoint: log.endpoint, status: log.response_status });

function ReplayAction({ log, onOpen }: { log: LogDetail; onOpen: (id: string) => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant="primary" leading={<RotateCw size={16} />} onClick={() => setAsking(true)}>
        Send again
      </Button>
      {asking && (
        <ReplayDialog
          log={log}
          onClose={() => setAsking(false)}
          onOpen={(id) => {
            setAsking(false);
            onOpen(id);
          }}
        />
      )}
    </>
  );
}

export function LogFace({
  id,
  writable,
  onOpen,
}: {
  id: string;
  writable: boolean;
  onOpen: (id: string) => void;
}) {
  const query = useLog(id);
  return (
    <>
      <DrawerHeader title={nameOf(query.data)} description={about} />
      <DrawerBody>
        <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={10} />}>
          <LogContent query={query} />
        </SkeletonSwap>
      </DrawerBody>
      {query.data && (
        <DrawerFooter>
          <Button variant="outline" href={hrefOf('log', { id })}>
            Open its page
          </Button>
          {writable && replayable(query.data) && <ReplayAction log={query.data} onOpen={onOpen} />}
        </DrawerFooter>
      )}
    </>
  );
}

function Body({ title, value }: { title: string; value: unknown }) {
  return (
    <section className={styles.part}>
      <h3>{title}</h3>
      {value === null || value === undefined ? (
        <p>Nothing was sent.</p>
      ) : (
        <CodeBlock language="json" code={pretty(value)} />
      )}
    </section>
  );
}

function Problem({ log }: { log: LogDetail }) {
  const help = explainLog(log);
  if (!help) return null;
  return (
    <Banner
      tone={log.response_status >= 500 ? 'red' : 'amber'}
      data-tour="logs-problem"
      title={help.reason ? withCode(help.reason) : `It was answered with ${log.response_status}`}
    >
      {withCode(help.fix)}{' '}
      {help.link && (
        <TextLink href={help.link.href} arrow>
          {help.link.label}
        </TextLink>
      )}
    </Banner>
  );
}

function LogContent({ query }: { query: ReturnType<typeof useLog> }) {
  const log = query.data;
  if (!log) return <ReadError query={query} />;
  const asked = Object.entries(log.query);
  return (
    <div className={styles.body}>
      <Problem log={log} />
      <KeyValueList data-tour="logs-facts">
        <KeyValue label="Status">
          <StatusCode status={log.response_status} />
        </KeyValue>
        <KeyValue label="Took" mono>
          {duration(log.latency_ms)}
        </KeyValue>
        <KeyValue label="Time">{date(log.created_at)}</KeyValue>
        {log.api_key ? (
          <KeyValue label="API key" copy={log.api_key.id}>
            <TextLink href={hrefOf('api-key', log.api_key)}>{log.api_key.name}</TextLink>
          </KeyValue>
        ) : (
          <KeyValue label="API key">None. Someone was signed in to the dashboard.</KeyValue>
        )}
        {log.user_agent && (
          <KeyValue label="Client">
            <span className={styles.wide}>{log.user_agent}</span>
          </KeyValue>
        )}
        {asked.length > 0 && (
          <KeyValue label="Query" mono>
            <span className={styles.wide}>
              {asked.map(([name, value]) => `${name}=${String(value)}`).join('&')}
            </span>
          </KeyValue>
        )}
        <KeyValue label="Same address">
          <TextLink
            href={hrefOf('log', {
              filter: { path: log.endpoint, source: log.api_key ? 'key' : 'all' },
            })}
          >
            Every request to {log.endpoint}
          </TextLink>
        </KeyValue>
        <KeyValue label="Request ID" mono copy={log.id}>
          {log.id}
        </KeyValue>
      </KeyValueList>
      <LinkedTo kind="log" id={log.id} skip={['api-key']} />
      <Body title="Request body" value={log.request_body} />
      <Body title="Response body" value={log.response_body} />
      {hasCode(log) && <LogCode log={log} />}
    </div>
  );
}

export function LogPage({ id, writable }: { id: string; writable: boolean }) {
  const query = useLog(id);
  const router = useRouter();
  const missing = query.error instanceof ApiError && query.error.status < 500;
  return (
    <PageBody>
      <PageTrail items={[{ label: nameOf(query.data) }]} />
      <PageHeader title={nameOf(query.data)} description={about} />
      {!query.data && missing ? (
        <NotFound
          title="This request could not be opened"
          error={query.error}
          back={{ label: 'All requests', href: '/logs' }}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <SectionCard
          title="Request"
          role="region"
          aria-label="Request"
          action={
            writable &&
            query.data &&
            replayable(query.data) && (
              <ReplayAction log={query.data} onOpen={(next) => router.push(`/logs/${next}`)} />
            )
          }
        >
          <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={10} />}>
            <LogContent query={query} />
          </SkeletonSwap>
        </SectionCard>
      )}
    </PageBody>
  );
}

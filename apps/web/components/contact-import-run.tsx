'use client';

import { Download, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, date, useApi } from '../lib/api';
import {
  countText,
  importText,
  isRunning,
  reached,
  type ImportRun,
  type ImportStatus,
} from '../lib/contact-import';
import { downloadFrom } from '../lib/download';
import { messageOf, RetryBanner, useAudienceReload } from './audience-parts';
import styles from './contact-import.module.css';
import { StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Card } from './ds/card';
import { Progress } from './ds/progress';
import { Skeleton } from './ds/skeleton';
import { TextLink } from './ds/text-link';
import { toast } from './ds/toast';

const saveProblems = (run: ImportRun) =>
  downloadFrom(
    `platform/contacts/imports/${run.id}/errors`,
    `import-problems-${run.created_at.slice(0, 10)}.csv`,
  ).catch((error: unknown) =>
    toast.error('The file did not download', { description: messageOf(error) }),
  );
const statuses: Record<ImportStatus, [label: string, tone: Tone]> = {
  queued: ['Waiting', 'neutral'],
  in_progress: ['Running', 'blue'],
  completed: ['Finished', 'sage'],
  failed: ['Failed', 'red'],
  canceled: ['Stopped', 'neutral'],
};

function Problems({ run }: { run: ImportRun }) {
  if (!run.counts.failed) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      leading={<Download aria-hidden="true" />}
      onClick={() => void saveProblems(run)}
    >
      Download the rows with a problem
    </Button>
  );
}

function Running({ run, writable }: { run: ImportRun; writable: boolean }) {
  const reload = useAudienceReload();
  const [stopping, setStopping] = useState(false);
  const done = reached(run.counts);
  const stop = async () => {
    setStopping(true);
    try {
      await api(`platform/contacts/imports/${run.id}/cancel`, 'POST', {});
    } catch (error) {
      toast.error('The import did not stop', { description: messageOf(error) });
    } finally {
      await reload();
      setStopping(false);
    }
  };
  return (
    <div className={styles.running}>
      <Progress
        labelled
        label={run.status === 'queued' ? 'Waiting to start' : 'Importing contacts'}
        value={run.counts.total ? done : undefined}
        max={run.counts.total || 1}
        tone="sage"
      />
      {writable && (
        <div className={styles.stop}>
          <p>You can leave this page. The import goes on.</p>
          <Button variant="outline" size="sm" loading={stopping} onClick={() => void stop()}>
            Stop the import
          </Button>
        </div>
      )}
    </div>
  );
}

export function endText(run: ImportRun) {
  if (run.status === 'canceled')
    return `${countText(run.counts)}. The people who came in before you stopped stay in your contacts.`;
  return `${countText(run.counts)}. ${run.status === 'failed' ? (run.error ?? 'Try the file again.') : 'People who unsubscribed stay unsubscribed.'}`;
}

function useRun(id: string) {
  const [live, setLive] = useState(true);
  const query = useApi<ImportRun>(`platform/contacts/imports/${id}`, live ? 1000 : undefined);
  const running = !query.data || isRunning(query.data);
  if (running !== live) setLive(running);
  const reload = useAudienceReload();
  const was = useRef(running);
  useEffect(() => {
    if (was.current && !running) void reload();
    was.current = running;
  }, [running, reload]);
  return query;
}

export function ImportProgress({ id }: { id: string }) {
  const query = useRun(id);
  const run = query.data;
  if (query.isError)
    return (
      <RetryBanner error={query.error} retry={() => void query.refetch()}>
        We could not read how far the import is
      </RetryBanner>
    );
  if (!run) return <Skeleton height={64} width="100%" />;
  if (isRunning(run)) return <Running run={run} writable />;
  return (
    <div className={styles.result}>
      <p>
        <strong>{importText(run).title}</strong>
      </p>
      <p>{endText(run)}</p>
      <Problems run={run} />
    </div>
  );
}

export function ImportNotice({ writable }: { writable: boolean }) {
  const [watched, setWatched] = useState('');
  const query = useApi<{ data: ImportRun[] }>(
    'platform/contacts/imports?limit=1',
    watched ? 2000 : 30_000,
  );
  const run = query.data?.data[0];
  const running = Boolean(run && isRunning(run));
  if (run && running && watched !== run.id) setWatched(run.id);
  const reload = useAudienceReload();
  const ended = Boolean(watched) && !running;
  useEffect(() => {
    if (ended) void reload();
  }, [ended, reload]);
  if (!run || run.id !== watched) return null;
  if (running)
    return (
      <Card role="region" aria-label="Import in progress">
        <Running run={run} writable={writable} />
      </Card>
    );
  const { tone, title } = importText(run);
  return (
    <Banner
      tone={tone}
      title={title}
      action={run.counts.failed > 0 ? <Problems run={run} /> : undefined}
      onDismiss={() => setWatched('')}
    >
      {endText(run)}
    </Banner>
  );
}

export function EarlierImports() {
  const query = useApi<{ data: ImportRun[] }>('platform/contacts/imports?limit=3');
  const runs = query.data?.data ?? [];
  if (!runs.length) return null;
  return (
    <section aria-label="Earlier large imports" className={styles.earlier}>
      <h4>Earlier large imports</h4>
      <ul>
        {runs.map((run) => {
          const [label, tone] = statuses[run.status];
          return (
            <li key={run.id}>
              <Upload size={16} aria-hidden="true" />
              <span>
                <time dateTime={run.created_at}>{date(run.created_at)}</time>
                <small>{countText(run.counts)}</small>
              </span>
              {run.counts.failed > 0 && (
                <TextLink onClick={() => void saveProblems(run)}>Get the problems</TextLink>
              )}
              <StatusPill tone={tone} live={isRunning(run)}>
                {label}
              </StatusPill>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

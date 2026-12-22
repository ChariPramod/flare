'use client';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, date, pretty, useApi } from '../lib/api';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ds/accordion';
import { Badge, StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Checkbox } from './ds/checkbox';
import { CodeBlock } from './ds/code-block';
import { DataList, DataListItem } from './ds/data-list';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from './ds/dialog';
import { EmptyState } from './ds/empty-state';
import { SkeletonRow, SkeletonSwap } from './ds/skeleton';
import styles from './publication-panel.module.css';

type DiffItem = {
  changed?: boolean;
  identifier: string;
  development: unknown;
  production: unknown;
  dependencies?: {
    layouts: { identifier: string; version: number }[];
    templates: { identifier: string; version: number }[];
    translations: { key: string }[];
  };
};
const kinds = ['workflows', 'layouts', 'translations', 'automations'] as const;
type Kind = (typeof kinds)[number];
type Diff = { diff_token: string } & Record<Kind, DiffItem[]>;

const tones: Record<string, Tone> = { completed: 'sage', failed: 'red' };
const words = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function Status({ children }: { children: string }) {
  return (
    <StatusPill tone={tones[children] ?? 'amber'} className={styles.status}>
      {children}
    </StatusPill>
  );
}

export function PublicationPanel({ open, close }: { open: boolean; close: () => void }) {
  const [busy, setBusy] = useState(false);
  if (!open && busy) setBusy(false);
  const hold = (event: Event) => {
    if (busy) event.preventDefault();
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && close()}>
      <DialogContent
        size="wide"
        aria-busy={busy || undefined}
        onEscapeKeyDown={hold}
        onInteractOutside={hold}
      >
        <DialogHeader
          title="Publish to Production"
          description="Review the selected resources and the content they need. Subscribers, integrations and topics stay in their environment."
          closeDisabled={busy}
        />
        <Publication busy={busy} onBusyChange={setBusy} close={close} />
      </DialogContent>
    </Dialog>
  );
}

type Step = { busy: boolean; onBusyChange: (busy: boolean) => void };

function Publication({ busy, onBusyChange, close }: Step & { close: () => void }) {
  const diff = useApi<Diff>('publish/diff');
  const recent = useApi<{ id: string; status: string; created_at: string }[]>('publications', 5000);
  const [selected, setSelected] = useState<Record<Kind, string[]>>({
    workflows: [],
    automations: [],
    layouts: [],
    translations: [],
  });
  const [operation, setOperation] = useState<string | null>(null);
  const [error, setError] = useState<unknown>();
  const accepting = useRef(false);
  const count = Object.values(selected).reduce((sum, value) => sum + value.length, 0);
  const publish = async () => {
    if (accepting.current) return;
    accepting.current = true;
    onBusyChange(true);
    setError(undefined);
    try {
      const result = await api<{ id: string }>('publish', 'POST', {
        ...selected,
        diff_token: diff.data?.diff_token,
      });
      setOperation(result.id);
      void recent.refetch();
    } catch (problem) {
      setError(problem);
    } finally {
      accepting.current = false;
      onBusyChange(false);
    }
  };
  return (
    <>
      <DialogBody>
        <div className={styles.body}>
          {operation ? (
            <PublicationStatus
              key={operation}
              id={operation}
              busy={busy}
              onBusyChange={onBusyChange}
              review={() => {
                setOperation(null);
                void diff.refetch();
              }}
            />
          ) : (
            <>
              {Boolean(error) && <Banner tone="red">{words(error)}</Banner>}
              {diff.error ? (
                <Banner
                  tone="red"
                  action={
                    <Button
                      size="xs"
                      variant="outline"
                      loading={diff.isFetching}
                      onClick={() => void diff.refetch()}
                    >
                      Try again
                    </Button>
                  }
                >
                  {words(diff.error)}
                </Banner>
              ) : (
                <SkeletonSwap
                  loading={diff.isPending}
                  label="Loading changes"
                  skeleton={
                    <>
                      <SkeletonRow columns={2} />
                      <SkeletonRow columns={2} />
                      <SkeletonRow columns={2} />
                    </>
                  }
                >
                  {diff.data && (
                    <Changes
                      diff={diff.data}
                      busy={busy}
                      selected={selected}
                      onSelect={(kind, identifier, chosen) =>
                        setSelected({
                          ...selected,
                          [kind]: chosen
                            ? [...selected[kind], identifier]
                            : selected[kind].filter((value) => value !== identifier),
                        })
                      }
                    />
                  )}
                </SkeletonSwap>
              )}
            </>
          )}
          {recent.error && (
            <Banner
              tone="red"
              action={
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  loading={recent.isFetching}
                  onClick={() => void recent.refetch()}
                >
                  Retry publication history
                </Button>
              }
            >
              {words(recent.error)}
            </Banner>
          )}
          {Boolean(recent.data?.length) && (
            <DataList title="Recent publications">
              {recent.data!.slice(0, 5).map((item) => (
                <DataListItem
                  key={item.id}
                  title={date(item.created_at)}
                  status={<Status>{item.status}</Status>}
                  action={
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      aria-label={`Open ${item.status} · ${date(item.created_at)}`}
                      onClick={() => setOperation(item.id)}
                    >
                      Open
                    </Button>
                  }
                />
              ))}
            </DataList>
          )}
        </div>
      </DialogBody>
      {!operation && (
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            Close
          </Button>
          <Button variant="primary" disabled={!count} loading={busy} onClick={() => void publish()}>
            {`Publish ${count} selected`}
          </Button>
        </DialogFooter>
      )}
    </>
  );
}

function includes({ layouts, templates, translations }: NonNullable<DiffItem['dependencies']>) {
  const content = [...layouts, ...templates].map(
    ({ identifier, version }) => `${identifier} v${version}`,
  );
  return `Includes ${content.join(', ') || 'compiled workflow content'}${
    translations.length ? ' and locale dictionaries' : ''
  }`;
}

function Changes({
  diff,
  busy,
  selected,
  onSelect,
}: {
  diff: Diff;
  busy: boolean;
  selected: Record<Kind, string[]>;
  onSelect: (kind: Kind, identifier: string, chosen: boolean) => void;
}) {
  const changed = kinds
    .map((kind) => ({
      kind,
      items: (diff[kind] ?? []).filter(
        (item) =>
          item.changed ?? JSON.stringify(item.development) !== JSON.stringify(item.production),
      ),
    }))
    .filter(({ items }) => items.length);
  if (!changed.length)
    return (
      <EmptyState size="compact" icon={<CircleCheck />} title="Production is up to date">
        Every workflow, layout, translation and automation is already published.
      </EmptyState>
    );
  return (
    <div className={styles.kinds}>
      {changed.map(({ kind, items }) => (
        <section key={kind} aria-label={sentence(kind)}>
          <h3 className={styles.kind}>{sentence(kind)}</h3>
          <Accordion type="multiple" className={styles.items}>
            {items.map((item) => (
              <AccordionItem key={item.identifier} value={item.identifier} className={styles.item}>
                <Checkbox
                  aria-label={item.identifier}
                  disabled={busy}
                  checked={selected[kind].includes(item.identifier)}
                  onCheckedChange={(chosen) => onSelect(kind, item.identifier, chosen === true)}
                  className={styles.check}
                />
                <AccordionTrigger
                  description={item.dependencies && includes(item.dependencies)}
                  trailing={
                    <Badge tone={item.production ? 'blue' : 'sage'}>
                      {item.production ? 'Updated' : 'New'}
                    </Badge>
                  }
                >
                  {item.identifier}
                </AccordionTrigger>
                <AccordionContent className={styles.versions}>
                  <CodeBlock language="Development" code={pretty(item.development) ?? 'null'} />
                  {Boolean(item.production) && (
                    <CodeBlock language="Production" code={pretty(item.production)} />
                  )}
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </section>
      ))}
    </div>
  );
}

function PublicationStatus({
  id,
  review,
  busy,
  onBusyChange,
}: Step & { id: string; review: () => void }) {
  const query = useApi<{
    status: string;
    error: string | null;
    items: {
      id: string;
      identifier: string;
      kind: string;
      status: string;
      attempts: number;
      error: string | null;
    }[];
  }>(`publications/${id}`, 2000);
  const client = useQueryClient();
  const [error, setError] = useState<unknown>();
  const [accepted, setAccepted] = useState(false);
  const accepting = useRef(false);
  const failed = query.data?.status === 'failed';
  const retry = async () => {
    if (accepting.current) return;
    accepting.current = true;
    onBusyChange(true);
    setError(undefined);
    setAccepted(false);
    try {
      await api(`publications/${id}/retry`, 'POST', {});
      setAccepted(true);
      void client.invalidateQueries();
    } catch (problem) {
      setError(problem);
    } finally {
      accepting.current = false;
      onBusyChange(false);
    }
  };
  return (
    <>
      <div className={styles.operation}>
        <span>
          Publication <code>{id}</code>
        </span>
        {query.data && <Status>{query.data.status}</Status>}
      </div>
      {Boolean(error) && <Banner tone="red">{words(error)}</Banner>}
      {query.error && (
        <Banner
          tone="red"
          action={
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Refresh publication status
            </Button>
          }
        >
          {words(query.error)}
        </Banner>
      )}
      {query.data?.error && <Banner tone="red">{query.data.error}</Banner>}
      {accepted && (
        <Banner tone="sage">
          Retry accepted. Closing this dialog does not cancel the operation.
        </Banner>
      )}
      {query.data?.status === 'completed' && (
        <Banner tone="sage">All selected resources and engine updates are verified.</Banner>
      )}
      {Boolean(query.data?.items.length) && (
        <DataList title="Resources">
          {query.data!.items.map((item) => (
            <DataListItem
              key={item.id}
              title={item.identifier}
              detail={
                item.error ??
                `${sentence(item.kind)} · ${item.attempts} ${item.attempts === 1 ? 'attempt' : 'attempts'}`
              }
              status={<Status>{item.status}</Status>}
            />
          ))}
        </DataList>
      )}
      {failed && (
        <div className={styles.recovery}>
          <Button
            variant="primary"
            size="sm"
            disabled={Boolean(query.error)}
            loading={busy}
            onClick={() => void retry()}
          >
            Retry publication
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={review}>
            Review corrected resources for replacement
          </Button>
        </div>
      )}
    </>
  );
}

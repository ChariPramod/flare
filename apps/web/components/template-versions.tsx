'use client';
import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { useApi } from '../lib/api';
import { Failure, Waiting } from './content-parts';
import { VersionList } from './content-versions';
import { Button } from './ds/button';
import { Dialog, DialogBody, DialogContent, DialogHeader } from './ds/dialog';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader } from './ds/drawer';
import { Segment, Segmented } from './ds/segmented';
import { Select, SelectItem } from './ds/select';
import { Skeleton } from './ds/skeleton';
import { fillFields } from './email-builder/render';
import { isDesigned, SafeEmailPreview } from './email-builder/safe-email-preview';
import { diffLines, type PublishedTemplate, type TemplateVersion } from './template-model';
import styles from './template-versions.module.css';

export type Pair = { from: number; to: number };
type Part = { changed: boolean; diff: string | null };
type Diff = { subject: Part; html: Part; text: Part };

export function TemplateVersions({
  id,
  name,
  open,
  onClose,
  onView,
  onCompare,
}: {
  id: string;
  name: string;
  open: boolean;
  onClose: () => void;
  onView: (version: number) => void;
  onCompare: (pair: Pair) => void;
}) {
  return (
    <Drawer open={open} onOpenChange={(next) => !next && onClose()}>
      <DrawerContent aria-describedby={undefined}>
        <DrawerHeader title="Versions" description={name} />
        <DrawerBody>
          <VersionList<TemplateVersion>
            path={`platform/templates/${id}`}
            actions={(row, rows) => {
              const newest = rows[0]!.version;
              const pair =
                row.version === newest
                  ? { from: rows[1]?.version ?? 0, to: newest }
                  : { from: row.version, to: newest };
              return (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Open version ${row.version}`}
                    onClick={() => onView(row.version)}
                  >
                    Open
                  </Button>
                  {pair.from > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Compare version ${pair.from} with version ${pair.to}`}
                      onClick={() => onCompare(pair)}
                    >
                      Compare
                    </Button>
                  )}
                </>
              );
            }}
          />
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

function VersionSelect({
  label,
  value,
  versions,
  onChange,
}: {
  label: string;
  value: number;
  versions: number[];
  onChange: (version: number) => void;
}) {
  return (
    <Select
      aria-label={label}
      value={String(value)}
      onValueChange={(next) => onChange(Number(next))}
    >
      {versions.map((version) => (
        <SelectItem key={version} value={String(version)}>
          Version {version}
        </SelectItem>
      ))}
    </Select>
  );
}

function Changes({ id, pair }: { id: string; pair: Pair }) {
  const query = useApi<Diff>(`platform/templates/${id}/versions/${pair.from}/diff/${pair.to}`);
  if (query.error)
    return <Failure error={query.error} what="The changes" onRetry={() => void query.refetch()} />;
  if (!query.data)
    return (
      <Waiting>
        <Skeleton width="100%" height={320} />
      </Waiting>
    );
  const parts = [
    { label: 'Subject', part: query.data.subject },
    { label: 'HTML', part: query.data.html },
    { label: 'Plain text', part: query.data.text },
  ].filter(({ part }) => part.changed && part.diff);
  if (!parts.length)
    return <p className={styles.note}>These two versions have the same subject, HTML and text.</p>;
  return parts.map(({ label, part }) => (
    <section key={label} className={styles.part}>
      <h3 className={styles.title}>{label}</h3>
      <div className={styles.diff} role="region" aria-label={`Changes in ${label}`} tabIndex={0}>
        {diffLines(part.diff!).map(({ kind, text }, index) => (
          <div key={index} className={styles.line} data-kind={kind}>
            <span aria-hidden="true">{kind === 'added' ? '+' : kind === 'removed' ? '−' : ''}</span>
            <code>
              {kind === 'added' && <span className="visually-hidden">Added: </span>}
              {kind === 'removed' && <span className="visually-hidden">Removed: </span>}
              {text || ' '}
            </code>
          </div>
        ))}
      </div>
    </section>
  ));
}

function Face({ id, version }: { id: string; version: number }) {
  const query = useApi<PublishedTemplate>(`templates/${id}?version=${version}`);
  const { data } = query;
  const values = {
    ...Object.fromEntries(
      Object.entries(data?.variables ?? {}).map(([name, value]) => [name, String(value ?? '')]),
    ),
    first_name: 'Alex',
    last_name: 'Morgan',
    email: 'alex@example.test',
  };
  return (
    <figure className={styles.face}>
      <figcaption>
        <span className={styles.note}>Version {version}</span>
        <strong>{data ? fillFields(data.subject, values, false) : ' '}</strong>
      </figcaption>
      {query.error ? (
        <Failure
          error={query.error}
          what={`Version ${version}`}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <div className={styles.paper}>
          {data && (
            <SafeEmailPreview
              title={`Version ${version}`}
              html={fillFields(data.html, values, true)}
              images={isDesigned(data.html)}
              scheme="light"
              height={460}
            />
          )}
        </div>
      )}
    </figure>
  );
}

export function CompareVersions({
  id,
  visual,
  start,
  latest,
  open,
  onClose,
}: {
  id: string;
  visual: boolean;
  start: Pair;
  latest: number;
  open: boolean;
  onClose: () => void;
}) {
  const [pair, setPair] = useState(start);
  const [as, setAs] = useState(visual ? 'email' : 'code');
  const versions = Array.from({ length: latest }, (_, index) => latest - index);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="wide" aria-describedby={undefined}>
        <DialogHeader title="Compare versions" />
        <DialogBody>
          <div className={styles.stack}>
            <div className={styles.bar}>
              <div className={styles.pair}>
                <VersionSelect
                  label="Compare from"
                  value={pair.from}
                  versions={versions}
                  onChange={(from) => setPair({ ...pair, from })}
                />
                <ArrowRight size={16} aria-hidden="true" />
                <VersionSelect
                  label="Compare to"
                  value={pair.to}
                  versions={versions}
                  onChange={(to) => setPair({ ...pair, to })}
                />
              </div>
              <Segmented label="Show the difference as" value={as} onValueChange={setAs}>
                <Segment value="email">Emails</Segment>
                <Segment value="code">Code</Segment>
              </Segmented>
            </div>
            {as === 'code' ? (
              <Changes id={id} pair={pair} />
            ) : (
              <div className={styles.faces}>
                <Face id={id} version={pair.from} />
                <Face id={id} version={pair.to} />
              </div>
            )}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

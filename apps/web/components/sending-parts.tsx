'use client';
import { Eye } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { date } from '../lib/api';
import { deliveryLabel } from '../lib/email-status';
import { Banner } from './ds/banner';
import { StatusPill, type Tone } from './ds/badge';
import { Button } from './ds/button';
import { Card } from './ds/card';
import { CodeBlock } from './ds/code-block';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageBody, PageColumns } from './ds/page-layout';
import { useDelayed } from './ds/delayed';
import { Skeleton, SkeletonText } from './ds/skeleton';
import { Spinner } from './ds/spinner';
import styles from './sending.module.css';

export const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error ?? 'Something went wrong. Try again.');

export const words = (value: string) => {
  const text = value.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export const waitingToLeave = ['queued', 'scheduled', 'held'];

const tones: Record<string, Tone> = {
  queued: 'blue',
  scheduled: 'blue',
  sent: 'blue',
  delivered: 'sage',
  opened: 'sage',
  clicked: 'sage',
  delivery_delayed: 'amber',
  held: 'amber',
  ambiguous: 'amber',
  bounced: 'red',
  complained: 'red',
  failed: 'red',
  suppressed: 'red',
};
export const deliveryName = (status: string) => words(deliveryLabel(status));

export function DeliveryPill({ status, uncertain }: { status: string; uncertain?: boolean }) {
  return (
    <StatusPill tone={uncertain ? 'amber' : (tones[status] ?? 'neutral')}>
      {uncertain ? 'Acceptance uncertain' : deliveryName(status)}
    </StatusPill>
  );
}

export function When({ at }: { at?: string | null }) {
  return (
    <time dateTime={at ?? undefined} className={styles.when}>
      {date(at)}
    </time>
  );
}

export function WithCode({ text }: { text: string }) {
  return text.split('`').map((part, index) =>
    index % 2 ? (
      <code key={index} className={styles.code}>
        {part}
      </code>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    ),
  );
}

export function ProblemBanner({
  error,
  title = 'That did not work',
  onRetry,
  busy,
}: {
  error: unknown;
  title?: string;
  onRetry?: () => void;
  busy?: boolean;
}) {
  if (!error) return null;
  return (
    <Banner
      tone="red"
      title={title}
      action={
        onRetry && (
          <Button size="sm" variant="outline" loading={busy} onClick={onRetry}>
            Retry
          </Button>
        )
      }
    >
      {message(error)}
    </Banner>
  );
}

export function ReadOnly({ children }: { children: ReactNode }) {
  return (
    <p className={styles.readOnly}>
      <Eye size={16} aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

export function EngineMissing() {
  return (
    <Card>
      <EmptyState
        picture={<EmptyPicture name="events" />}
        title="The Rust email engine is not running"
      >
        This page reads from Flare’s Rust email engine, which this deployment does not run. Start
        it, then reload the page. Everything else in the dashboard keeps working without it.
      </EmptyState>
    </Card>
  );
}

export function NotFound({
  title,
  error,
  back,
  onRetry,
  busy,
}: {
  title: string;
  error: unknown;
  back: { label: string; href: string };
  onRetry: () => void;
  busy: boolean;
}) {
  return (
    <Card>
      <EmptyState
        kind="failure"
        headingLevel={2}
        picture={<EmptyPicture name="search" />}
        title={title}
        action={
          <Button size="sm" variant="outline" loading={busy} onClick={onRetry}>
            Retry
          </Button>
        }
        secondary={
          <Button size="sm" variant="ghost" href={back.href}>
            {back.label}
          </Button>
        }
      >
        {message(error)}
      </EmptyState>
    </Card>
  );
}

function SkeletonPanel({ lines, height }: { lines: number; height?: number }) {
  return (
    <Card className={styles.skeleton}>
      <Skeleton shape="text" width="36%" />
      {height ? <Skeleton height={height} width="100%" /> : <SkeletonText lines={lines} />}
    </Card>
  );
}

export function DetailSkeleton({ aside = true, label }: { aside?: boolean; label: string }) {
  const shown = useDelayed(true);
  const main = (
    <>
      <SkeletonPanel lines={6} />
      <SkeletonPanel lines={1} height={280} />
    </>
  );
  return (
    <PageBody aria-busy="true">
      <div className={styles.loading} data-shown={shown || undefined}>
        <div className={styles.skeletonHead}>
          <Skeleton width={280} height={28} />
          <Skeleton shape="text" width={360} />
        </div>
        {aside ? (
          <PageColumns asideLabel="Loading details" aside={<SkeletonPanel lines={7} />}>
            {main}
          </PageColumns>
        ) : (
          main
        )}
      </div>
      <span role="status" className="visually-hidden">
        {shown ? label : ''}
      </span>
    </PageBody>
  );
}

export const lockedEmail = (html: string) =>
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">${html}`;

export function EmailFrame({ title, document }: { title: string; document: string }) {
  return (
    <div className={styles.frame}>
      <iframe title={title} sandbox="" referrerPolicy="no-referrer" srcDoc={document} />
    </div>
  );
}

export function PlainText({ children }: { children: string }) {
  return (
    <pre tabIndex={0} className={styles.plain}>
      {children}
    </pre>
  );
}

export function Source({ code, language }: { code: string; language: string }) {
  return <CodeBlock code={code} language={language} className={styles.source} />;
}

export function Waiting({ children }: { children: ReactNode }) {
  const shown = useDelayed(true);
  return (
    <p className={styles.waiting} data-shown={shown || undefined}>
      <Spinner size={16} label={null} />
      {children}
    </p>
  );
}

export function Quiet({ children }: { children: ReactNode }) {
  return <p className={styles.quiet}>{children}</p>;
}

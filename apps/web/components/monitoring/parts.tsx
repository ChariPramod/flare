'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import { RotateCw, ServerOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { Card } from '../ds/card';
import { EmptyState } from '../ds/empty-state';
import { SectionCard, type SectionCardProps } from '../ds/page-layout';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { StatusDot, type DotTone } from '../ds/status-dot';
import { TextLink } from '../ds/text-link';
import styles from './parts.module.css';

type Loaded<T> = Pick<
  UseQueryResult<T>,
  'data' | 'error' | 'isPending' | 'isFetching' | 'isPlaceholderData' | 'refetch'
>;

export function withCode(text: string) {
  return text.split('`').map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part));
}

type Failing = Pick<Loaded<unknown>, 'error' | 'isFetching' | 'refetch'>;

function RetryButton({ query }: { query: Failing }) {
  return (
    <Button
      size="sm"
      variant="outline"
      leading={<RotateCw size={14} />}
      loading={query.isFetching}
      onClick={() => void query.refetch()}
    >
      Retry
    </Button>
  );
}

export function ReadFailure({ query }: { query: Failing }) {
  return (
    <EmptyState size="compact" kind="failure" action={<RetryButton query={query} />}>
      {query.error && withCode(query.error.message)}
    </EmptyState>
  );
}

export function ReadError({ query, title }: { query: Failing; title?: string }) {
  if (!query.error) return null;
  return (
    <Banner tone="red" title={title} action={<RetryButton query={query} />}>
      <span>{withCode(query.error.message)}</span>
    </Banner>
  );
}

export function ReportCard<T>({
  title,
  query,
  skeleton = <SkeletonText lines={5} />,
  className = '',
  children,
  ...rest
}: Omit<SectionCardProps, 'title' | 'children'> & {
  title: string;
  query: Loaded<T>;
  skeleton?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  return (
    <SectionCard
      {...rest}
      role="region"
      aria-label={title}
      aria-busy={query.isPlaceholderData || undefined}
      title={title}
      className={className}
    >
      <div className={styles.report}>
        <ReadError query={query} />
        {(query.data !== undefined || query.isPending) && (
          <SkeletonSwap loading={query.isPending} skeleton={skeleton}>
            {query.data !== undefined && children(query.data)}
          </SkeletonSwap>
        )}
      </div>
    </SectionCard>
  );
}

export type Figure = { name: string; value: ReactNode; tone?: DotTone; href?: string };
export function Figures({ rows }: { rows: Figure[] }) {
  return (
    <dl className={styles.figures}>
      {rows.map(({ name, value, tone, href }) => (
        <div key={name}>
          <dt>
            {tone && <StatusDot tone={tone} />}
            {href ? (
              <TextLink variant="quiet" href={href}>
                {name}
              </TextLink>
            ) : (
              name
            )}
          </dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function EngineMissing() {
  return (
    <Card>
      <EmptyState icon={<ServerOff />} title="The Rust email engine is not running">
        This page reads from Flare’s Rust email engine, which this deployment does not run. Start
        it, then reload the page. Everything else in the dashboard keeps working without it.
      </EmptyState>
    </Card>
  );
}

'use client';

import { Trophy, X } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useApi } from '../lib/api';
import {
  bestOf,
  comparedRates,
  compareHref,
  mostCompared,
  readCompared,
  sentCampaigns,
  type ComparedRate,
} from '../lib/campaign-compare';
import type { CampaignLine, CampaignPage } from '../lib/campaign-root';
import styles from './campaign-compare.module.css';
import { shortMoment } from './campaign-model';
import { Badge } from './ds/badge';
import { Banner } from './ds/banner';
import { Button, IconButton } from './ds/button';
import { MultiCombobox } from './ds/combobox';
import { DataTable, RowActions, TableNumber, TableTitle } from './ds/data-table';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { formatNumber } from './ds/motion';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Field } from './ds/text-field';
import { PageTrail } from './page-trail';

const audienceOf = ({ audience_id, audience }: CampaignLine) =>
  audience_id ? (audience.segment?.name ?? 'A deleted list') : 'All contacts';

function Rate({ row, measure, best }: { row: CampaignLine; measure: ComparedRate; best: boolean }) {
  const value = row.results?.sent ? row.results[measure.rate] : null;
  if (value == null) return <TableNumber value={null} />;
  const text = `${formatNumber(value * 100, value === 0 || value === 1 ? 0 : 1)}%`;
  const count = `${formatNumber(row.results?.[measure.count] ?? 0)} people`;
  return (
    <span title={count} className={styles.rate}>
      {best ? (
        <Badge tone="sage" icon={<Trophy />}>
          {text}
          <span className="visually-hidden">, the best</span>
        </Badge>
      ) : (
        text
      )}
    </span>
  );
}

export function CampaignCompare() {
  const params = useSearchParams();
  const query = useApi<CampaignPage>(sentCampaigns, 30000);
  const ids = readCompared(params.get('compare'));
  const known = query.data?.data ?? [];
  const rows = ids.flatMap((id) => known.find((row) => row.id === id) ?? []);
  const lost = query.data ? ids.length - rows.length : 0;
  const change = (next: string[]) =>
    history.replaceState(null, '', compareHref(next.slice(-mostCompared)));
  return (
    <PageBody>
      <PageTrail items={[{ label: 'Compare' }]} />
      <PageHeader
        title="Compare campaigns"
        description="See which subject, audience or day worked best. Opened, clicked and unsubscribed are shares of the emails that arrived."
        back={{ label: 'Campaigns', href: '/broadcasts' }}
      />
      {query.error && query.data && (
        <Banner
          tone="red"
          action={
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        >
          These numbers could not be refreshed. {query.error.message}
        </Banner>
      )}
      <Field
        label="Campaigns to compare"
        help={`Up to ${mostCompared}, from the last 100 you sent.`}
        className={styles.picker}
      >
        <MultiCombobox
          label="Campaigns to compare"
          noun={['campaign', 'campaigns']}
          placeholder="Search your sent campaigns"
          loading={query.isPending}
          values={rows.map(({ id }) => id)}
          onValuesChange={change}
          options={known.map((row) => ({
            value: row.id,
            label: row.name,
            hint: shortMoment(row.started_at ?? row.updated_at),
          }))}
        />
      </Field>
      {lost > 0 && (
        <Banner tone="amber">
          {lost === 1 ? 'One campaign' : `${lost} campaigns`} in this link{' '}
          {lost === 1 ? 'is' : 'are'} not shown: not sent yet, deleted, or older than your last 100.
        </Banner>
      )}
      <DataTable
        label="Compared campaigns"
        noun="campaigns"
        lines={2}
        loading={query.isPending}
        skeletonRows={Math.max(2, ids.length)}
        rows={rows}
        rowId={(row) => row.id}
        rowName={(row) => row.name}
        rowHref={(row) => `/broadcasts/${row.id}`}
        columns={[
          {
            id: 'name',
            header: 'Campaign',
            cell: (row) => (
              <TableTitle
                title={<span title={row.name}>{row.name}</span>}
                detail={[audienceOf(row), row.subject].filter(Boolean).join(' · ')}
                badge={row.variants.length ? <Badge variant="outline">A/B test</Badge> : undefined}
              />
            ),
          },
          {
            id: 'date',
            header: 'Sent',
            width: 128,
            cell: (row) => {
              const at = row.started_at ?? row.updated_at;
              return (
                <time dateTime={at} className={styles.date}>
                  {shortMoment(at)}
                </time>
              );
            },
          },
          {
            id: 'recipients',
            header: 'Emails',
            kind: 'number',
            width: 80,
            cell: (row) => <TableNumber value={row.results?.sent ?? null} />,
          },
          ...comparedRates.map((measure) => ({
            id: measure.rate,
            header: measure.header,
            kind: 'number' as const,
            width: measure.rate === 'unsubscribe_rate' ? 120 : 96,
            cell: (row: CampaignLine) => (
              <Rate row={row} measure={measure} best={bestOf(rows, measure) === row.id} />
            ),
          })),
          {
            id: 'actions',
            header: 'Actions',
            kind: 'actions',
            width: 56,
            cell: (row) => (
              <RowActions>
                <IconButton
                  size="xs"
                  label={`Take ${row.name} out`}
                  onClick={() => change(ids.filter((id) => id !== row.id))}
                >
                  <X size={16} aria-hidden="true" />
                </IconButton>
              </RowActions>
            ),
          },
        ]}
        empty={
          query.error ? (
            <EmptyState
              kind="failure"
              title="Your campaigns could not be loaded"
              action={
                <Button variant="outline" onClick={() => void query.refetch()}>
                  Try again
                </Button>
              }
            >
              {query.error.message}
            </EmptyState>
          ) : (
            <EmptyState
              picture={<EmptyPicture name="campaigns" />}
              title={known.length ? 'Choose the campaigns to compare' : 'Nothing to compare yet'}
            >
              {known.length
                ? 'Pick two or more above, or select them in the campaign list.'
                : 'Send a campaign first. Its results can then be put next to the next one.'}
            </EmptyState>
          )
        }
      />
      {rows.some(({ results }) => results?.sent) && (
        <p className={styles.note}>Opens are an estimate: some mail apps hide or invent them.</p>
      )}
    </PageBody>
  );
}

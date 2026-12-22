'use client';
import { useApi } from '../../lib/api';
import { Badge } from '../ds/badge';
import { TableNumber, TableTitle } from '../ds/data-table';
import { TextLink } from '../ds/text-link';
import type { DayRange } from '../operations/address';
import { emailsHref, type EmailFilter } from '../operations/links';
import { percent } from './details';
import { TableCard } from './table-card';

type Bounce = {
  type: string;
  code: string | null;
  meaning: string;
  message: string | null;
  providers: string[];
  count: number;
  share: number;
};
export function BounceReasons({
  scope,
  range,
  filter,
}: {
  scope: string;
  range: DayRange;
  filter: EmailFilter;
}) {
  const query = useApi<{ data: Bounce[] }>(`platform/metrics/bounces?${scope}`, 60000, true);
  return (
    <TableCard<Bounce>
      id="bounce-reasons"
      tour="monitoring-reasons"
      title="Bounce reasons"
      note="Why receiving servers refused your email, most common first."
      query={query}
      rows={query.data?.data.slice(0, 10) ?? []}
      rowId={({ type, code, message }) => `${type}/${code}/${message}`}
      rowName={({ meaning }) => meaning}
      rowHref={({ providers }) =>
        emailsHref(
          {
            ...filter,
            reached: 'bounced',
            ...(providers.length === 1 && { provider: providers[0] }),
          },
          range,
        )
      }
      lines={2}
      skeletonRows={4}
      empty={{
        title: 'No bounces in this period',
        text: 'Every receiving server accepted your email.',
      }}
      columns={[
        {
          id: 'reason',
          header: 'Reason',
          cell: ({ meaning, message, code }) => (
            <TableTitle
              title={<span title={meaning}>{meaning}</span>}
              detail={<span title={message ?? undefined}>{message ?? code}</span>}
            />
          ),
        },
        {
          id: 'type',
          header: 'Type',
          kind: 'pill',
          cell: ({ type }) => <Badge tone={type === 'Permanent' ? 'red' : 'amber'}>{type}</Badge>,
        },
        {
          id: 'providers',
          header: 'Mailbox providers',
          width: 200,
          cell: ({ providers }) => (
            <span title={providers.join(', ')}>{providers.slice(0, 3).join(', ')}</span>
          ),
        },
        {
          id: 'count',
          header: 'Recipients',
          kind: 'number',
          cell: ({ count }) => <TableNumber value={count} />,
        },
        {
          id: 'share',
          header: 'Share',
          kind: 'number',
          width: 88,
          cell: ({ share }) => percent(share),
        },
      ]}
    />
  );
}

type LinkRow = { link: string; clicked: number; unique_clicked: number };
export function TopLinks({
  scope,
  range,
  filter,
}: {
  scope: string;
  range: DayRange;
  filter: EmailFilter;
}) {
  const query = useApi<{ data: LinkRow[] }>(
    `platform/metrics/links?limit=10&${scope}`,
    60000,
    true,
  );
  return (
    <TableCard<LinkRow>
      title="Top links"
      note="The links people clicked most."
      action={
        Boolean(query.data?.data.length) && (
          <TextLink href={emailsHref({ ...filter, reached: 'clicked' }, range)} arrow>
            Clicked emails
          </TextLink>
        )
      }
      query={query}
      rows={query.data?.data ?? []}
      rowId={({ link }) => link}
      skeletonRows={4}
      empty={{
        title: 'No clicks in this period',
        text: 'Turn on click tracking on a domain to count clicks.',
      }}
      columns={[
        { id: 'link', header: 'Link', cell: ({ link }) => <span title={link}>{link}</span> },
        {
          id: 'people',
          header: 'People',
          kind: 'number',
          width: 88,
          cell: ({ unique_clicked }) => <TableNumber value={unique_clicked} />,
        },
        {
          id: 'clicks',
          header: 'Clicks',
          kind: 'number',
          width: 88,
          cell: ({ clicked }) => <TableNumber value={clicked} />,
        },
      ]}
    />
  );
}

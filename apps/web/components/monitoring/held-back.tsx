'use client';
import { useApi } from '../../lib/api';
import { counts } from '../ds/chart';
import { formatRate } from '../ds/chart/format';
import { TableNumber, TableTitle } from '../ds/data-table';
import { emailsHref } from '../operations/links';
import { holdsBack, localDay, type HeldBack as Row, type Listed } from './data';
import { TableCard } from './table-card';

export function HeldBack() {
  const query = useApi<Listed<Row>>('platform/metrics/destinations', 60000);
  return (
    <TableCard<Row>
      title="Who slows your email down"
      note="Last 24 hours, every domain."
      query={query}
      rows={holdsBack(query.data?.data ?? [])}
      rowId={({ provider }) => provider}
      rowName={({ provider }) => provider}
      rowHref={({ provider }) => {
        const [from, to] = [localDay(new Date(Date.now() - 86400000)), localDay(new Date())];
        return emailsHref({ reached: 'delivery_delayed', provider }, { start: from, end: to });
      }}
      noun="mailbox providers"
      lines={2}
      skeletonRows={2}
      empty={{
        title: 'No provider holds your email back',
        text: 'In the last 24 hours nobody asked Flare to try again later.',
      }}
      columns={[
        {
          id: 'provider',
          header: 'Mailbox provider',
          cell: ({ provider }) => <span title={provider}>{provider}</span>,
        },
        {
          id: 'why',
          header: 'Usual reason',
          width: 440,
          cell: ({ usual_reason: reason }) =>
            reason ? (
              <TableTitle
                title={<span title={reason.meaning}>{reason.meaning}</span>}
                detail={reason.message && <span title={reason.message}>{reason.message}</span>}
              />
            ) : (
              'The provider gave no reason'
            ),
        },
        {
          id: 'share',
          header: 'Held back',
          width: 168,
          cell: ({ deferral_rate, deferred, recipients }) => (
            <TableTitle
              title={formatRate(deferral_rate)}
              detail={`${counts.full(deferred)} of ${counts.full(recipients)} emails`}
            />
          ),
        },
        {
          id: 'waiting',
          header: 'Still trying',
          kind: 'number',
          width: 104,
          cell: ({ waiting }) => <TableNumber value={waiting} />,
        },
      ]}
    />
  );
}

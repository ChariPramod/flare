'use client';
import { useSearchParams } from 'next/navigation';
import { useApi } from '../../lib/api';
import { TableTitle } from '../ds/data-table';
import { Select, SelectItem } from '../ds/select';
import { TextLink } from '../ds/text-link';
import { ServerPages, writeAddress } from '../sending-list';
import { When } from '../sending-parts';
import { behindAlert } from './alert-places';
import { alertName, openFor, type Alert, type Rule } from './alerts';
import type { Listed } from './data';
import { TableCard } from './table-card';

const pageSize = 10;

export function AlertHistory({ rules }: { rules?: Rule[] }) {
  const params = useSearchParams();
  const after = params.get('after') ?? '';
  const rule = params.get('history') ?? '';
  const search = new URLSearchParams({ status: 'resolved', limit: String(pageSize) });
  if (after) search.set('after', after);
  if (rule) search.set('rule_id', rule);
  const query = useApi<Listed<Alert>>(`platform/alerts?${search}`, 60000, true);
  const now = new Date();
  const rows = query.data?.data ?? [];
  const last = rows.at(-1);
  const turn = (next: string) => writeAddress('', { after: next }, 'push');
  return (
    <TableCard<Alert>
      id="history"
      tour="alerts-history"
      title="History"
      note="Alerts that closed, newest first."
      action={
        rules &&
        (rules.length > 1 || rule) && (
          <Select
            size="sm"
            tone="surface"
            aria-label="Rule"
            value={rule || 'all'}
            onValueChange={(value) =>
              writeAddress('', { history: value === 'all' ? '' : value, after: '' })
            }
          >
            <SelectItem value="all">Every rule</SelectItem>
            {rules.map(({ id, name }) => (
              <SelectItem key={id} value={id}>
                {name}
              </SelectItem>
            ))}
          </Select>
        )
      }
      query={query}
      rows={rows}
      rowId={({ id }) => id}
      noun="alerts"
      lines={2}
      skeletonRows={3}
      empty={{
        title: after
          ? 'Nothing on this page'
          : rule
            ? 'No alert of this rule has closed'
            : 'No alert has closed yet',
        text: 'An alert moves here once its value has been back to normal for 10 minutes.',
      }}
      columns={[
        {
          id: 'alert',
          header: 'Alert',
          cell: (alert) => (
            <TableTitle
              title={alertName(alert, rules)}
              detail={<span title={alert.message}>{alert.message}</span>}
            />
          ),
        },
        {
          id: 'behind',
          header: 'Behind it',
          width: 208,
          cell: (alert) => {
            const place = behindAlert(alert, now);
            return place && <TextLink href={place.href}>{place.label}</TextLink>;
          },
        },
        {
          id: 'opened',
          header: 'Opened',
          width: 144,
          cell: ({ created_at }) => <When at={created_at} />,
        },
        { id: 'lasted', header: 'Lasted', width: 112, cell: (alert) => openFor(alert) },
      ]}
      footer={
        (after || query.data?.has_more) && (
          <ServerPages
            label="Alert history pages"
            previous="Newest alerts"
            next="Older alerts"
            previousText="Newest"
            nextText="Older"
            onPrevious={after ? () => turn('') : undefined}
            onNext={query.data?.has_more && last ? () => turn(last.id) : undefined}
          >
            {pageSize} at a time
          </ServerPages>
        )
      }
    />
  );
}

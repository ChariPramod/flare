'use client';
import { useState } from 'react';
import { useApi } from '../../lib/api';
import { Card } from '../ds/card';
import { HeatGrid } from '../ds/chart';
import { Segment, Segmented } from '../ds/segmented';
import styles from './board.module.css';
import { busiestText, heatGrid, hours, longWeekdays, weekdays, type Heatmap } from './data';
import { ReadError, ReportCard } from './parts';

const kinds = {
  sent: { label: 'Sent', most: 'Most email goes out', empty: 'No email was sent' },
  opened: { label: 'Opened', most: 'People open most', empty: 'No email was opened' },
  clicked: { label: 'Clicked', most: 'People click most', empty: 'No link was clicked' },
};
type Kind = keyof typeof kinds;

export function BusyCard({
  scope,
  period,
  first = 'sent',
}: {
  scope: string;
  period: string;
  first?: Kind;
}) {
  const [kind, setKind] = useState<Kind>(first);
  const { label, most, empty } = kinds[kind];
  const query = useApi<Heatmap>(`platform/metrics/heatmap?metric=${kind}&${scope}`, 60000, true);
  const when = `${period}, in your local time.`;
  if (query.error && !query.data)
    return (
      <ReportCard title="Busiest hours" description={when} query={query}>
        {() => null}
      </ReportCard>
    );
  return (
    <Card
      role="region"
      aria-label="Busiest hours"
      aria-busy={query.isPlaceholderData || undefined}
      className={styles.card}
    >
      <ReadError query={query} />
      <HeatGrid
        size="lg"
        name="Busiest hours"
        summary={[busiestText(most, query.data?.busiest ?? null), when].filter(Boolean).join(' ')}
        unit={label}
        corner="Day"
        rows={weekdays}
        columns={hours}
        ticks={[0, 3, 6, 9, 12, 15, 18, 21].map((column) => ({ column, text: hours[column]! }))}
        title={(row, column) => `${longWeekdays[row]}, ${hours[column]}:00`}
        values={query.data ? heatGrid(query.data.data) : []}
        loading={query.isPending}
        empty={`${empty} in this period`}
        picker={
          <Segmented
            label="Count"
            size="sm"
            value={kind}
            onValueChange={(next) => setKind(next as Kind)}
          >
            {Object.entries(kinds).map(([value, item]) => (
              <Segment key={value} value={value}>
                {item.label}
              </Segment>
            ))}
          </Segmented>
        }
      />
    </Card>
  );
}

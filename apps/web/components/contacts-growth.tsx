'use client';

import { useState } from 'react';
import { useApi } from '../lib/api';
import { people } from '../lib/contacts';
import styles from './contacts-aside.module.css';
import { Card } from './ds/card';
import { formatDay, formatShortDay, LineChart } from './ds/chart';
import { Select, SelectItem } from './ds/select';
import { TextLink } from './ds/text-link';

type Totals = { subscribed: number; unsubscribed: number; net: number };
export type Growth = {
  totals: Totals;
  previous: Totals;
  data: { date: string; subscribed: number; unsubscribed: number }[];
};
const periods = { 30: '30 days', 90: '90 days', 365: '1 year' } as const;
const dayLength = 86_400_000;

const signed = (net: number) =>
  `${net < 0 ? '−' : net > 0 ? '+' : ''}${Math.abs(net).toLocaleString('en')}`;

export function growthText({ totals, previous }: Growth, period: string) {
  const moved = `${people(totals.subscribed)} joined, ${totals.unsubscribed.toLocaleString('en')} left.`;
  if (!previous.subscribed && !previous.unsubscribed) return moved;
  return `${moved} It was ${signed(previous.net)} in the ${period} before.`;
}

export function ContactsGrowth() {
  const [days, setDays] = useState<keyof typeof periods>(30);
  const from = new Date(Date.now() - (days - 1) * dayLength).toISOString().slice(0, 10);
  const query = useApi<Growth>(`platform/contacts/growth?from=${from}`, undefined, true);
  const growth = query.data;
  const rows = growth?.data ?? [];
  const net = growth?.totals.net ?? 0;
  const moved = rows.some(({ subscribed, unsubscribed }) => subscribed || unsubscribed);
  return (
    <Card role="region" aria-label="Growth" className={styles.growth}>
      <LineChart
        area
        name="Growth"
        value={growth && signed(net)}
        summary={
          growth ? growthText(growth, periods[days]) : 'People who joined and left, day by day'
        }
        pointName="Day"
        height={112}
        loading={query.isPending}
        labels={rows.map(({ date }) => formatShortDay(date))}
        titles={rows.map(({ date }) => formatDay(date))}
        series={
          moved
            ? [
                { key: 'joined', name: 'Joined', values: rows.map((row) => row.subscribed) },
                {
                  key: 'left',
                  name: 'Left',
                  values: rows.map((row) => row.unsubscribed),
                  color: 'amber',
                },
              ]
            : []
        }
        picker={
          <Select
            size="sm"
            aria-label="Period of the growth chart"
            value={String(days)}
            onValueChange={(value) => setDays(Number(value) as keyof typeof periods)}
            className={styles.period}
          >
            {Object.entries(periods).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </Select>
        }
        empty={
          query.isError && !growth ? (
            <>
              The growth did not load.{' '}
              <TextLink onClick={() => void query.refetch()}>Try again</TextLink>
            </>
          ) : (
            'Nobody joined or left in this period.'
          )
        }
      />
    </Card>
  );
}

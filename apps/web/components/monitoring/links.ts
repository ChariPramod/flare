import { dayStart, hourStart } from '../side-panel/sections/numbers';
import type { DayRange } from '../operations/address';
import { emailsHref, type EmailFilter } from '../operations/links';
import { localDay, type Counted, type Days } from './data';

export const periodRange = (days: Days, now: Date): DayRange => ({
  start: localDay(days === '1' ? hourStart(now, 23) : dayStart(now, Number(days) - 1)),
  end: localDay(now),
});

const dayOfPeriod = (period: string) =>
  period.length > 10 ? localDay(new Date(period)) : period.slice(0, 10);

const reached: Partial<Record<keyof Counted, string>> = {
  sent: 'sent',
  delivered: 'delivered',
  delivery_delayed: 'delivery_delayed',
  bounced: 'bounced',
  failed: 'failed',
  suppressed: 'suppressed',
  complained: 'complained',
  unique_opened: 'opened',
  unique_clicked: 'clicked',
};

export const filterFor = (key: string): EmailFilter =>
  key === 'errors'
    ? { status: 'bounced,failed' }
    : { reached: reached[key as keyof Counted] ?? 'sent' };

export function dayHref(period: string, key: string | null, filter: EmailFilter = {}) {
  const day = dayOfPeriod(period);
  return emailsHref({ ...filter, ...filterFor(key ?? 'sent') }, { start: day, end: day });
}

const watched: Partial<Record<keyof Counted, string>> = {
  bounced: 'bounce_rate',
  complained: 'complaint_rate',
  delivery_delayed: 'delivery_latency',
};
export const alertMetricOf = (key: keyof Counted) => watched[key];

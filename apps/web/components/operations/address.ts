'use client';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { addDays, localToday } from '../ds/dates';
import { writeAddress } from '../sending-list';

export function useAddressItem(key: string) {
  const id = useSearchParams().get(key) ?? '';
  const [last, setLast] = useState(id);
  if (id && id !== last) setLast(id);
  return {
    id: last,
    open: Boolean(id),
    show: (next: string) => writeAddress('', { [key]: next }, 'push'),
    close: () => writeAddress('', { [key]: '' }),
  };
}

export type DayRange = { start: string; end: string };
const plainDay = /^\d{4}-\d{2}-\d{2}$/;

export function dayOf(value: string | null) {
  if (!value) return '';
  if (plainDay.test(value)) return Number.isNaN(Date.parse(value)) ? '' : value;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? '' : localToday(at);
}

export function readRange(params: URLSearchParams): DayRange | null {
  const [start, end] = [dayOf(params.get('from')), dayOf(params.get('to'))];
  return start && end && start <= end ? { start, end } : null;
}

const localMidnight = (day: string) => new Date(`${day}T00:00:00`);
export function rangeTimes({ start, end }: DayRange, now: Date) {
  const last = localMidnight(addDays(end, 1)).getTime() - 1;
  return {
    from: localMidnight(start).toISOString(),
    to: new Date(Math.min(last, now.getTime())).toISOString(),
  };
}

const mostDays = 366;
const usualDays = 7;
export function metricRange(params: URLSearchParams, now: Date): DayRange {
  const today = localToday(now);
  const oldest = addDays(today, 1 - mostDays);
  const chosen = readRange(params);
  if (chosen && chosen.start >= oldest && chosen.start <= today)
    return { start: chosen.start, end: chosen.end < today ? chosen.end : today };
  const asked = Number(params.get('days'));
  const days = Number.isInteger(asked) && asked > 0 && asked < mostDays ? asked : usualDays;
  return { start: addDays(today, 1 - days), end: today };
}

export type DayCount = { day: string; sent: number; delivered: number };
export function everyDay(
  rows: { day: string; sent: number; delivered: number }[],
  { from, to }: { from: string; to: string },
): DayCount[] {
  const found = new Map(rows.map((row) => [row.day.slice(0, 10), row]));
  const days: DayCount[] = [];
  for (let day = from.slice(0, 10); day <= to.slice(0, 10); day = addDays(day, 1)) {
    const row = found.get(day);
    days.push({ day, sent: Number(row?.sent ?? 0), delivered: Number(row?.delivered ?? 0) });
  }
  return days;
}

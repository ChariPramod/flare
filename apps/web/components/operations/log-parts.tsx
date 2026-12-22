'use client';
import { useApi } from '../../lib/api';
import { StatusPill } from '../ds/badge';
import type { Filter } from '../ds/filter-logic';
import { Filters, type FilterField } from '../ds/filters';
import { Select, SelectItem } from '../ds/select';
import { writeAddress } from '../sending-list';
import { latest } from './filters';
import { logFields, methods, sources } from './log-query';
import styles from './operations.module.css';

export function StatusCode({ status }: { status: number }) {
  const tone = status < 300 ? 'sage' : status < 400 ? 'neutral' : status < 500 ? 'amber' : 'red';
  return <StatusPill tone={tone}>{status}</StatusPill>;
}

export const changeLogs = (values: Record<string, string>) =>
  writeAddress('', { ...values, page: '' });

export function SourceSelect({ source, disabled }: { source: string; disabled: boolean }) {
  return (
    <span className={styles.source} data-tour="logs-source">
      <Select
        size="sm"
        tone="surface"
        aria-label="Requests from"
        value={source}
        disabled={disabled}
        onValueChange={(next) => changeLogs({ source: next })}
      >
        {sources.map(({ value, label }) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </Select>
    </span>
  );
}

const is = [{ value: 'is', label: 'is' }];
const plainFields: FilterField[] = [
  { id: 'path', label: 'Address', operators: is },
  {
    id: 'method',
    label: 'Method',
    operators: is,
    options: methods.map((value) => ({ value, label: value })),
  },
  { id: 'status', label: 'Status code', operators: is, inputMode: 'decimal' },
];

export function LogFilters({ chosen, only = logFields }: { chosen: Filter[]; only?: string[] }) {
  const keys = useApi<{ id: string; name: string }[]>('api-keys').data ?? [];
  const picked = chosen.find(({ field }) => field === 'api_key_id')?.values[0];
  const options = keys.map(({ id, name }) => ({ value: id, label: name }));
  if (picked && !keys.some(({ id }) => id === picked))
    options.push({ value: picked, label: picked.slice(0, 8) });
  const fields = [
    ...(options.length ? [{ id: 'api_key_id', label: 'API key', operators: is, options }] : []),
    ...plainFields,
  ].filter(({ id }) => only.includes(id));
  return (
    <Filters
      fields={fields}
      value={chosen.filter(({ field }) => only.includes(field))}
      onValueChange={(next) => {
        const values = latest(next, only);
        changeLogs({ ...values, path: values.path ? `/${values.path.replace(/^\/+/, '')}` : '' });
      }}
    />
  );
}

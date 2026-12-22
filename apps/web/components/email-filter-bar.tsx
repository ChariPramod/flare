'use client';
import { Flag, Globe, Inbox, KeyRound, Tag } from 'lucide-react';
import { useApi } from '../lib/api';
import { filterKinds, type ObjectKind } from '../lib/connections';
import { ConnectedFilters } from './connected-filters';
import { Button } from './ds/button';
import { DateRangePicker } from './ds/date-picker';
import { localToday } from './ds/dates';
import { AppliedFilter, FilterChip, FilterChips } from './ds/filter-chip';
import { Filters, type FilterField } from './ds/filters';
import { Select, SelectItem } from './ds/select';
import {
  emailStatuses,
  problems,
  quickFilters,
  reachedSteps,
  type readEmailFilter,
} from './email-filter';
import { latest, readFilters } from './operations/filters';
import { deliveryName } from './sending-parts';
import styles from './sending.module.css';

type Named = { id: string; name: string };
const is = [{ value: 'is', label: 'is' }];
const anyStatus = 'any';
const linkKinds: Record<string, ObjectKind> = { ...filterKinds, log_id: 'log' };
const asOptions = (items: Named[] = []) =>
  items.map(({ id, name }) => ({ value: id, label: name }));

function useFields(): FilterField[] {
  const domains = useApi<Named[]>('domains');
  const keys = useApi<{ data: Named[] }>('platform/api-keys');
  const choices: FilterField[] = [
    {
      id: 'domain_id',
      label: 'Domain',
      icon: <Globe size={14} />,
      operators: is,
      options: asOptions(domains.data),
    },
    {
      id: 'api_key_id',
      label: 'API key',
      icon: <KeyRound size={14} />,
      operators: is,
      options: asOptions(keys.data?.data),
    },
  ];
  return [
    { id: 'tag', label: 'Tag', icon: <Tag size={14} />, operators: is },
    ...choices.filter(({ options }) => options?.length),
    {
      id: 'reached',
      label: 'Ever was',
      icon: <Flag size={14} />,
      operators: is,
      options: reachedSteps.map((value) => ({ value, label: deliveryName(value) })),
    },
    { id: 'provider', label: 'Mailbox provider', icon: <Inbox size={14} />, operators: is },
  ];
}

export function EmailFilterBar({
  params,
  asked,
  onChange,
  onClear,
}: {
  params: URLSearchParams;
  asked: ReturnType<typeof readEmailFilter>;
  onChange: (values: Record<string, string>) => void;
  onClear: () => void;
}) {
  const fields = useFields();
  const names = fields.map(({ id }) => id);
  const known = ({ options }: FilterField, value: string) =>
    !options || options.some((option) => option.value === value);
  const chosen = readFilters(params, names).filter(({ field, values }) =>
    known(
      fields.find(({ id }) => id === field)!,
      values[0]!,
    ),
  );
  const named = new Set(chosen.map(({ field }) => field));
  const links = Object.fromEntries(Object.entries(asked.links).filter(([key]) => !named.has(key)));
  const { status, range, recipient, sender } = asked;
  const several = status.includes(',') && status !== problems;
  return (
    <>
      <FilterChips label="Show" data-tour="emails-quick">
        {quickFilters.map(({ value, label }) => (
          <FilterChip
            key={label}
            selected={status === value}
            onSelectedChange={(on) => onChange({ status: on ? value : '' })}
          >
            {label}
          </FilterChip>
        ))}
      </FilterChips>
      <Select
        size="sm"
        tone="surface"
        aria-label="Status"
        className={styles.status}
        value={several || !status ? anyStatus : status}
        onValueChange={(next) => onChange({ status: next === anyStatus ? '' : next })}
      >
        <SelectItem value={anyStatus}>Any status</SelectItem>
        <SelectItem value={problems}>Any problem</SelectItem>
        {emailStatuses.map((value) => (
          <SelectItem key={value} value={value}>
            {deliveryName(value)}
          </SelectItem>
        ))}
      </Select>
      <span className={styles.dates}>
        <DateRangePicker
          size="sm"
          tone="surface"
          label="Created between"
          placeholder="Any date"
          value={range}
          max={localToday()}
          onValueChange={({ start, end }) => onChange({ from: start, to: end })}
        />
      </span>
      {several && (
        <AppliedFilter name="Status" operator="is one of" onRemove={() => onChange({ status: '' })}>
          {status.split(',').map(deliveryName).join(', ')}
        </AppliedFilter>
      )}
      {sender && (
        <AppliedFilter name="Sender" operator="is" onRemove={() => onChange({ from: '' })}>
          {sender}
        </AppliedFilter>
      )}
      {recipient && (
        <AppliedFilter name="Recipient" operator="is" onRemove={() => onChange({ to: '' })}>
          {recipient}
        </AppliedFilter>
      )}
      <ConnectedFilters
        filter={links}
        kinds={linkKinds}
        onRemove={(key) => onChange({ [key]: '' })}
      />
      <Filters
        fields={fields}
        value={chosen}
        onValueChange={(next) => onChange({ ...latest(next, names), ...links })}
      />
      {Object.keys(asked.filter).length > chosen.length && (
        <Button size="sm" variant="ghost" onClick={onClear}>
          Clear all
        </Button>
      )}
    </>
  );
}

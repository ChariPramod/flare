'use client';

import { useQuery } from '@tanstack/react-query';
import { useDeferredValue, useState } from 'react';
import { api, useApi } from '../../lib/api';
import { Combobox } from '../ds/combobox';
import styles from './people.module.css';
import { personName, type Person } from './person';

export function PersonPicker({
  value,
  onChoose,
}: {
  value: string;
  onChoose: (id: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const search = useDeferredValue(typed.trim().slice(0, 100));
  const query = useApi<{ data: Person[] }>(
    `platform/subscribers?${new URLSearchParams({ limit: '20', ...(search && { search }) })}`,
    undefined,
    true,
  );
  const path = `platform/subscribers/${encodeURIComponent(value)}`;
  const chosen = useQuery({
    queryKey: ['api', path],
    queryFn: ({ signal }) => api<Person>(path, 'GET', undefined, undefined, signal),
    enabled: value !== '',
    retry: false,
  });
  const found = query.data?.data ?? [];
  const missing = value && !typed && !found.some(({ subscriber_id }) => subscriber_id === value);
  return (
    <div className={styles.pick} onBlur={() => setTyped('')}>
      <Combobox
        label="Person"
        size="sm"
        value={value}
        options={[
          ...(typed ? [] : [{ value: '', label: 'Person: any' }]),
          ...(missing
            ? [{ value, label: chosen.data ? personName(chosen.data) : value, keywords: value }]
            : []),
          ...found.map((person) => ({
            value: person.subscriber_id,
            label: personName(person),
            keywords: `${person.subscriber_id} ${person.email ?? ''} ${typed}`,
          })),
        ]}
        loading={query.isPending}
        empty={query.error ? 'The people did not load' : 'Nobody matches'}
        onQueryChange={setTyped}
        onValueChange={(next) => onChoose(next ?? '')}
      />
    </div>
  );
}

'use client';

import { useDeferredValue, useState } from 'react';
import { useApi } from '../../lib/api';
import { Combobox } from '../ds/combobox';
import type { FieldSize } from '../ds/text-field';
import styles from './people.module.css';

export type Topic = {
  id: string;
  key: string;
  name: string;
  subscribers: number;
  created_at: string;
};

export const topicsPath = 'platform/workflow-topics';
export const topicPath = (key: string) => `${topicsPath}/${encodeURIComponent(key)}`;

export const topicsLike = (search = '') =>
  `${topicsPath}?${new URLSearchParams({ limit: '100', ...(search && { search }) })}`;

export function useTopic(key: string) {
  const query = useApi<{ data: Topic[] }>(topicsLike(key));
  return { query, topic: query.data?.data.find((topic) => topic.key === key) };
}

export function TopicPicker({
  label,
  placeholder,
  size,
  chosen,
  first,
  hidden,
  onChoose,
}: {
  label: string;
  placeholder?: string;
  size?: FieldSize;
  chosen?: Pick<Topic, 'key' | 'name'>;
  first?: string;
  hidden?: Set<string>;
  onChoose: (topic?: Topic) => void;
}) {
  const [typed, setTyped] = useState('');
  const search = useDeferredValue(typed.trim().slice(0, 100));
  const query = useApi<{ data: Topic[] }>(topicsLike(search), undefined, true);
  const found = (query.data?.data ?? []).filter(({ key }) => !hidden?.has(key));
  const missing = chosen && !typed && !found.some(({ key }) => key === chosen.key);
  return (
    <div className={styles.pick} onBlur={() => setTyped('')}>
      <Combobox
        label={label}
        size={size}
        placeholder={placeholder}
        value={chosen?.key ?? (first ? '' : null)}
        options={[
          ...(first && !typed ? [{ value: '', label: first }] : []),
          ...[...(missing ? [chosen] : []), ...found].map(({ key, name }) => ({
            value: key,
            label: name,
            keywords: `${key} ${typed}`,
          })),
        ]}
        loading={query.isPending}
        empty={query.error ? 'The topics did not load' : 'No topic matches'}
        onQueryChange={setTyped}
        onValueChange={(value) => onChoose(found.find(({ key }) => key === value))}
      />
    </div>
  );
}

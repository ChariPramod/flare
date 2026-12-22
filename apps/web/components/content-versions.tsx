'use client';
import type { ReactNode } from 'react';
import { useApi } from '../lib/api';
import { momentText } from './campaign-model';
import { authorName, type Author } from './content-author';
import { Failure, Waiting } from './content-parts';
import styles from './content-versions.module.css';
import { Badge } from './ds/badge';
import { SkeletonText } from './ds/skeleton';

export type Version = {
  id: string;
  version: number;
  current: boolean;
  note?: string | null;
  created_by: Author;
  created_at: string;
};
type VersionPage<Row> = { data: Row[]; has_more: boolean };

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function VersionList<Row extends Version>({
  path,
  detail,
  actions,
}: {
  path: string;
  detail?: (row: Row) => ReactNode;
  actions: (row: Row, rows: Row[]) => ReactNode;
}) {
  const query = useApi<VersionPage<Row>>(`${path}/versions?limit=100`);
  if (!query.data)
    return query.error ? (
      <Failure error={query.error} what="The versions" onRetry={() => void query.refetch()} />
    ) : (
      <Waiting>
        <SkeletonText lines={6} />
      </Waiting>
    );
  const { data: rows, has_more } = query.data;
  if (!rows.length)
    return <p className={styles.note}>No version yet. The first one is made when you publish.</p>;
  return (
    <>
      <ul className={styles.list}>
        {rows.map((row) => {
          const author = authorName(row.created_by);
          return (
            <li key={row.id}>
              <span className={styles.words}>
                <span className={styles.name}>
                  Version {row.version}
                  {row.current && <Badge tone="sage">Current</Badge>}
                </span>
                {row.note && <span className={styles.said}>{row.note}</span>}
                <span className={styles.note}>
                  {sentence(momentText(row.created_at))}
                  {author && `, ${author}`}
                  {detail && <> · {detail(row)}</>}
                </span>
              </span>
              <span className={styles.actions}>{actions(row, rows)}</span>
            </li>
          );
        })}
      </ul>
      {has_more && <p className={styles.note}>Only the latest 100 versions are shown.</p>}
    </>
  );
}

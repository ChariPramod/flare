'use client';
import { useState } from 'react';
import { ApiError } from '../lib/api';
import { Card } from './ds/card';
import { CodeBlock } from './ds/code-block';
import { DataTable, type TableColumn } from './ds/data-table';
import { useDelayed } from './ds/delayed';
import { PageSection } from './ds/page-layout';
import { SkeletonText } from './ds/skeleton';
import { Field } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { Quiet } from './sending-parts';
import styles from './operator.module.css';

export const isStale = (error: unknown) => error instanceof ApiError && error.status === 409;

const shortest = 10;
const longest = 2000;

export function useReason() {
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState('');
  return {
    value,
    problem,
    change: (next: string) => {
      setValue(next);
      setProblem('');
    },
    missing: () => {
      const short = value.trim().length < shortest;
      if (short) setProblem(`Write at least ${shortest} characters.`);
      return short;
    },
  };
}
export type Reason = ReturnType<typeof useReason>;

export function ReasonField({
  label,
  help = `Kept in the staff record. At least ${shortest} characters.`,
  reason,
}: {
  label: string;
  help?: string;
  reason: Reason;
}) {
  return (
    <Field label={label} help={help} error={reason.problem}>
      <Textarea
        rows={2}
        maxLength={longest}
        value={reason.value}
        onChange={(event) => reason.change(event.target.value)}
      />
    </Field>
  );
}

export function Tile({
  label,
  value,
  note,
  bad = false,
}: {
  label: string;
  value: string;
  note?: string;
  bad?: boolean;
}) {
  return (
    <Card role="group" aria-label={label} data-bad={bad || undefined} className={styles.tile}>
      <p>{label}</p>
      <p className={styles.figure}>{value}</p>
      {note && <p>{note}</p>}
    </Card>
  );
}

export function Block<Row>({
  title,
  description,
  empty,
  rows,
  rowId,
  columns,
  lines = 1,
}: {
  title: string;
  description?: string;
  empty: string;
  rows: Row[];
  rowId: (row: Row) => string;
  columns: TableColumn<Row>[];
  lines?: 1 | 2;
}) {
  return (
    <PageSection title={title} description={description}>
      {rows.length ? (
        <DataTable
          label={title}
          density="compact"
          lines={lines}
          rows={rows}
          rowId={rowId}
          columns={columns}
        />
      ) : (
        <Card>
          <Quiet>{empty}</Quiet>
        </Card>
      )}
    </PageSection>
  );
}

export function Waiting({ label }: { label: string }) {
  const shown = useDelayed(true);
  return (
    <div aria-busy="true" data-shown={shown || undefined} className={styles.waiting}>
      <SkeletonText lines={4} />
      <span role="status" className="visually-hidden">
        {shown ? label : ''}
      </span>
    </div>
  );
}

export function FullRecord({ value }: { value: unknown }) {
  return (
    <details className={styles.record}>
      <summary>Full record</summary>
      <CodeBlock code={JSON.stringify(value, null, 2)} language="JSON" />
    </details>
  );
}

'use client';
import { useMemo } from 'react';
import { Combobox } from '../../ds/combobox';
import styles from './console.module.css';
import type { Operation } from './openapi';

export const MethodName = ({ method }: { method: string }) => (
  <span className={styles.method} data-method={method}>
    {method}
  </span>
);

export function OperationPicker({
  operations,
  chosen,
  onChoose,
}: {
  operations: Operation[];
  chosen: Operation | undefined;
  onChoose: (operation: Operation) => void;
}) {
  const options = useMemo(
    () =>
      operations
        .filter((operation) => !operation.problem || operation.id === chosen?.id)
        .map(({ id, method, path, name, group }) => ({
          value: id,
          label: `${method} ${path}`,
          hint: name,
          group,
          keywords: `${name} ${group}`,
        })),
    [operations, chosen?.id],
  );
  return (
    <Combobox
      label="Endpoint"
      value={chosen?.id ?? null}
      options={options}
      noun="endpoint"
      placeholder="Search by name or address, such as send an email"
      onValueChange={(id) => {
        const next = operations.find((operation) => operation.id === id);
        if (next) onChoose(next);
      }}
    />
  );
}

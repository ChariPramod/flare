import { useState } from 'react';

type Shown = Record<string, boolean>;
const keyOf = (table: string) => `flare-columns:${table}`;

export function readColumns(table: string): Shown {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(keyOf(table)) ?? '{}');
    if (!saved || typeof saved !== 'object') return {};
    return Object.fromEntries(
      Object.entries(saved).filter((entry): entry is [string, boolean] => entry[1] === !!entry[1]),
    );
  } catch {
    return {};
  }
}

export function useColumns(table: string) {
  const [shown, setShown] = useState<Shown>(() => readColumns(table));
  const show = (id: string, next: boolean) => {
    const all = { ...shown, [id]: next };
    setShown(all);
    try {
      localStorage.setItem(keyOf(table), JSON.stringify(all));
    } catch {
      return;
    }
  };
  return { isShown: (id: string, usual: boolean) => shown[id] ?? usual, show };
}

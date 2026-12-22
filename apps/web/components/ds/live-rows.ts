'use client';

import { useState, type AnimationEvent } from 'react';

export type LivePhase = 'still' | 'arrived' | 'leaving';
export type LiveRow<Item> = { item: Item; phase: LivePhase };

export function mergeRows<Item extends { id: string }>(
  rows: LiveRow<Item>[],
  items: Item[],
): LiveRow<Item>[] {
  const next = new Set(items.map(({ id }) => id));
  const before = new Map(rows.map((row) => [row.item.id, row]));
  const merged: LiveRow<Item>[] = items.map((item) => {
    const phase = before.get(item.id)?.phase;
    return { item, phase: phase === undefined || phase === 'leaving' ? 'arrived' : phase };
  });
  rows.forEach((row, index) => {
    if (next.has(row.item.id)) return;
    const previous = rows[index - 1]?.item.id;
    const at = merged.findIndex(({ item }) => item.id === previous) + 1;
    const after = rows.slice(index + 1).find(({ item }) => next.has(item.id))?.item.id;
    const place =
      at ||
      Math.max(
        0,
        merged.findIndex(({ item }) => item.id === after),
      );
    merged.splice(place, 0, { item: row.item, phase: 'leaving' });
  });
  return merged;
}

export function useLiveRows<Source, Item extends { id: string }>(
  source: Source,
  read: (source: Source) => Item[],
) {
  const [state, setState] = useState(() => ({
    source,
    rows: read(source).map((item): LiveRow<Item> => ({ item, phase: 'still' })),
  }));
  if (state.source !== source) setState({ source, rows: mergeRows(state.rows, read(source)) });
  const drop = (id: string) =>
    setState((now) => ({
      ...now,
      rows: now.rows.filter((row) => row.item.id !== id || row.phase !== 'leaving'),
    }));
  return { rows: state.rows, drop };
}

export function hasLeft(event: AnimationEvent<HTMLElement>) {
  const { target, currentTarget } = event;
  if (target !== currentTarget || currentTarget.dataset.live !== 'leaving') return false;
  return currentTarget.getAnimations().every(({ playState }) => playState === 'finished');
}

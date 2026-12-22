import {
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { clamp } from './scale';

export type Place = { column: number; row: number | null };
export type Explored = Place & {
  shown: boolean;
  pinned: boolean;
  keys: boolean;
  moved: boolean;
};
export type Grid = { columns: number; rows: number; cells?: boolean };

export function nextPlace(key: string, place: Place, { columns, rows, cells }: Grid): Place | null {
  const { column, row } = place;
  const to = (next: number) => ({ column: clamp(next, 0, columns - 1), row });
  if (key === 'ArrowLeft') return to(column - 1);
  if (key === 'ArrowRight') return to(column + 1);
  if (key === 'Home') return to(0);
  if (key === 'End') return to(columns - 1);
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return null;
  if (!cells && rows < 2) return null;
  const next = clamp((row ?? -1) + (key === 'ArrowDown' ? 1 : -1), cells ? 0 : -1, rows - 1);
  return { column, row: next < 0 ? null : next };
}

export function useExplore({
  locate,
  onChange,
  onOpen,
  ...grid
}: Grid & {
  locate: (x: number, y: number) => Place | null;
  onOpen?: (place: Place) => void;
  onChange?: (column: number | null) => void;
}) {
  const [state, setState] = useState<Explored>({
    column: grid.columns - 1,
    row: grid.cells ? 0 : null,
    shown: false,
    pinned: false,
    keys: false,
    moved: false,
  });
  const change = (next: Explored) => {
    if (next.shown !== state.shown || next.column !== state.column) {
      onChange?.(next.shown ? next.column : null);
    }
    setState(next);
  };
  const go = (place: Place, keys: boolean) => {
    if (
      state.shown &&
      state.keys === keys &&
      state.column === place.column &&
      state.row === place.row
    ) {
      return;
    }
    change({ ...state, ...place, shown: true, keys, moved: state.shown });
  };
  const letGo = () => {
    if (state.shown) change({ ...state, shown: false, pinned: false });
  };
  const follow = (event: PointerEvent<HTMLElement>) => {
    if (state.pinned) return;
    const box = event.currentTarget.getBoundingClientRect();
    const place = locate(event.clientX - box.left, event.clientY - box.top);
    if (place) go(place, false);
    else letGo();
  };
  return {
    ...state,
    column: clamp(state.column, 0, Math.max(grid.columns - 1, 0)),
    row: state.row === null ? null : clamp(state.row, 0, Math.max(grid.rows - 1, 0)),
    letGo,
    pointAt: (place: Place) => {
      if (!state.pinned) go(place, false);
    },
    handlers: {
      onPointerMove: follow,
      onPointerDown: follow,
      onPointerLeave: (event: PointerEvent<HTMLElement>) => {
        if (event.pointerType !== 'touch' && !state.pinned) letGo();
      },
      onFocus: (event: FocusEvent<HTMLElement>) => {
        if (event.currentTarget.matches(':focus-visible') && !state.shown) go(state, true);
      },
      onBlur: letGo,
      onClick: (event: MouseEvent<HTMLElement>) => {
        const touched = (event.nativeEvent as globalThis.PointerEvent).pointerType === 'touch';
        if (!onOpen || touched) return;
        const box = event.currentTarget.getBoundingClientRect();
        const place = locate(event.clientX - box.left, event.clientY - box.top);
        if (place) onOpen(place);
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key === 'Escape' && state.shown) {
          event.stopPropagation();
          return letGo();
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          if (onOpen && state.shown) return onOpen(state);
          return change({
            ...state,
            shown: true,
            keys: true,
            moved: false,
            pinned: !(state.pinned && state.shown),
          });
        }
        const place = nextPlace(event.key, state, grid);
        if (!place) return;
        event.preventDefault();
        go(state.shown ? place : { ...state, ...(event.key === 'Home' ? place : {}) }, true);
      },
    },
  };
}

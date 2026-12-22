import { useEffect, useState, useSyncExternalStore } from 'react';
import { slowFactor, useSlowMotion } from '../ds/motion';

const key = 'flare-sidebar-collapsed';
const listeners = new Set<() => void>();
let remembered: boolean | undefined;

function read() {
  try {
    remembered ??= localStorage.getItem(key) === 'true';
  } catch {
    remembered ??= false;
  }
  return remembered;
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function setCollapsed(collapsed: boolean) {
  remembered = collapsed;
  try {
    localStorage.setItem(key, String(collapsed));
  } catch {
    remembered = collapsed;
  }
  for (const notify of listeners) notify();
}

export const useCollapsed = () => useSyncExternalStore(subscribe, read, () => false);

export type Phase = 'still' | 'closing' | 'opening';
export const phaseLength = 560;

export function usePhase(collapsed: boolean): Phase {
  const factor = useSlowMotion() ? slowFactor : 1;
  const [seen, setSeen] = useState<{ collapsed: boolean; phase: Phase }>({
    collapsed,
    phase: 'still',
  });
  if (seen.collapsed !== collapsed) {
    setSeen({ collapsed, phase: collapsed ? 'closing' : 'opening' });
  }
  useEffect(() => {
    if (seen.phase === 'still') return;
    const timer = setTimeout(
      () => setSeen((now) => ({ ...now, phase: 'still' })),
      phaseLength * factor,
    );
    return () => clearTimeout(timer);
  }, [seen, factor]);
  return seen.phase;
}

'use client';

import { useEffect, useEffectEvent } from 'react';

const busy =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

export function usePageKey(key: string | undefined, act: () => void) {
  const run = useEffectEvent((event: KeyboardEvent) => {
    if (event.key.toLowerCase() !== key?.toLowerCase()) return;
    if (event.defaultPrevented || event.repeat) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.target as Element | null)?.closest?.(busy)) return;
    event.preventDefault();
    act();
  });
  useEffect(() => {
    if (!key) return;
    const listen = (event: KeyboardEvent) => run(event);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, [key]);
}

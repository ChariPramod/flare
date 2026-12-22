'use client';

import { useCallback, useEffect, useState } from 'react';

type Click = Pick<
  MouseEvent,
  'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'defaultPrevented'
>;
type Anchor = Pick<HTMLAnchorElement, 'href' | 'target'> & { download: string };

export function leavesPage(click: Click, anchor: Anchor, here: string) {
  if (click.defaultPrevented || click.button !== 0) return false;
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (anchor.download || (anchor.target && anchor.target !== '_self')) return false;
  const to = new URL(anchor.href, here);
  const from = new URL(here);
  if (!to.protocol.startsWith('http')) return false;
  return to.origin !== from.origin || to.pathname !== from.pathname || to.search !== from.search;
}

export function useLeaveGuard(dirty: boolean, { links = true }: { links?: boolean } = {}) {
  const [nudge, setNudge] = useState(0);
  const mayLeave = useCallback(() => {
    if (dirty) setNudge((now) => now + 1);
    return !dirty;
  }, [dirty]);
  useEffect(() => {
    if (!dirty || !links) return;
    const stopClick = (event: MouseEvent) => {
      const anchor = (event.target as Element).closest?.('a');
      if (!anchor?.href || !leavesPage(event, anchor, location.href)) return;
      event.preventDefault();
      event.stopPropagation();
      mayLeave();
    };
    const stopUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    document.addEventListener('click', stopClick, true);
    window.addEventListener('beforeunload', stopUnload);
    return () => {
      document.removeEventListener('click', stopClick, true);
      window.removeEventListener('beforeunload', stopUnload);
    };
  }, [dirty, links, mayLeave]);
  return { nudge, mayLeave };
}

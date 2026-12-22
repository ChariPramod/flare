'use client';

import { useRef } from 'react';

export function openerOf(element: Element | null) {
  let opener = element;
  for (let menu = opener?.closest('[role=menu]'); menu; menu = opener?.closest('[role=menu]')) {
    const trigger = document.getElementById(menu.getAttribute('aria-labelledby') ?? '');
    if (!trigger) break;
    opener = trigger;
  }
  return opener instanceof HTMLElement && opener !== document.body ? opener : null;
}

function hasMovedOn() {
  const current = document.activeElement;
  return current instanceof HTMLElement && current !== document.body && current.tabIndex >= 0;
}

export function useReturnFocus({
  onOpenAutoFocus,
  onCloseAutoFocus,
}: {
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (event: Event) => {
      opener.current = openerOf(document.activeElement);
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented || !opener.current?.isConnected) return;
      event.preventDefault();
      if (!hasMovedOn()) opener.current.focus();
    },
  };
}

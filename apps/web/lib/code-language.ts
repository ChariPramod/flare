'use client';

import { useSyncExternalStore } from 'react';

export const codeLanguages = ['Node', 'cURL', 'Python'] as const;
const key = 'flare-code-language';
const changed = 'flare:code-language';

function read() {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}
function subscribe(notify: () => void) {
  window.addEventListener(changed, notify);
  window.addEventListener('storage', notify);
  return () => {
    window.removeEventListener(changed, notify);
    window.removeEventListener('storage', notify);
  };
}
export function setCodeLanguage(name: string) {
  try {
    localStorage.setItem(key, name);
  } catch {
    return;
  }
  window.dispatchEvent(new Event(changed));
}
export function useCodeLanguage(names: readonly string[] = codeLanguages) {
  const saved = useSyncExternalStore(subscribe, read, () => '');
  return names.includes(saved) ? saved : (names[0] ?? '');
}

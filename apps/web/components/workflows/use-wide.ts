'use client';

import { useSyncExternalStore } from 'react';

const query = '(min-width: 901px)';
const listen = (notify: () => void) => {
  const media = matchMedia(query);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
};

export const useWide = () =>
  useSyncExternalStore(
    listen,
    () => matchMedia(query).matches,
    () => true,
  );

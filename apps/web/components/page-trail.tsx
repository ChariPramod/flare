'use client';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type Crumb = { label: string; href?: string };

const Trail = createContext<{ crumbs: Crumb[]; set: (crumbs: Crumb[]) => void }>({
  crumbs: [],
  set: () => {},
});

export function PageTrailProvider({ children }: { children: ReactNode }) {
  const [crumbs, set] = useState<Crumb[]>([]);
  const value = useMemo(() => ({ crumbs, set }), [crumbs]);
  return <Trail.Provider value={value}>{children}</Trail.Provider>;
}

export function usePageTrail() {
  return useContext(Trail).crumbs;
}

export function PageTrail({ items }: { items: Crumb[] }) {
  const { set } = useContext(Trail);
  const key = JSON.stringify(items);
  useEffect(() => {
    set(JSON.parse(key) as Crumb[]);
    return () => set([]);
  }, [key, set]);
  return null;
}

import type { ReactNode } from 'react';

export type CommandEntry = {
  id: string;
  title: string;
  hint?: string;
  keywords?: string;
  icon?: ReactNode;
  shortcut?: string;
  note?: string;
  blocked?: string;
};
export type CommandGroup = { heading: string; items: CommandEntry[] };

export function filterCommands(groups: CommandGroup[], query: string) {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return groups
    .map(({ heading, items }) => ({
      heading,
      items: items.filter(({ title, keywords = '' }) => {
        const text = `${title} ${keywords} ${heading}`.toLocaleLowerCase();
        return words.every((word) => text.includes(word));
      }),
    }))
    .filter(({ items }) => items.length > 0);
}

export function matchParts(title: string, query: string) {
  const start = title.toLocaleLowerCase().indexOf(query.trim().toLocaleLowerCase());
  if (!query.trim() || start < 0) return null;
  const end = start + query.trim().length;
  return [title.slice(0, start), title.slice(start, end), title.slice(end)] as const;
}

export function stepRow(active: number, count: number, step: 1 | -1) {
  return count ? (active + step + count) % count : 0;
}

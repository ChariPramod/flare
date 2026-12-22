import type { WorkflowRow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { translatedKeys } from '../workflows/compiled';
import type { Translated } from './types';

export type Place = { label: string; href: string };
export type Gap = {
  locale: string;
  missing: number;
  workflows: { id: string; name: string; missing: number }[];
};

export const languageHref = (workflow: string, locale: string, missing = false) =>
  `${hrefOf('translation', { id: locale, parent_id: workflow })}${missing ? '&missing=1' : ''}`;

export function gapsOf(rows: Translated[]): Gap[] {
  const gaps = new Map<string, Gap>();
  for (const { workflow, name, languages } of rows)
    for (const { locale, base, missing_keys } of languages) {
      if (base) continue;
      const gap = gaps.get(locale) ?? { locale, missing: 0, workflows: [] };
      gap.missing += missing_keys.length;
      if (missing_keys.length)
        gap.workflows.push({ id: workflow, name, missing: missing_keys.length });
      gaps.set(locale, gap);
    }
  return [...gaps.values()].toSorted(
    (one, other) => other.missing - one.missing || one.locale.localeCompare(other.locale),
  );
}

type Layouts = {
  layouts?: { identifier: string; name: string; html: string; translations: boolean }[];
};

export function placesOf(row: WorkflowRow & { content_dependencies?: Layouts | null }) {
  const places = new Map<string, Place[]>();
  const add = (keys: string[], place: Place) => {
    for (const key of keys) places.set(key, [...(places.get(key) ?? []), place]);
  };
  const { workflowId, steps } = row.source_definition ?? row.definition;
  for (const { stepId, name, controlValues } of steps)
    add(translatedKeys(controlValues), {
      label: name,
      href: `${hrefOf('workflow', { id: workflowId })}?${new URLSearchParams({ step: stepId })}`,
    });
  for (const { identifier, name, html, translations } of row.content_dependencies?.layouts ?? [])
    if (translations)
      add(translatedKeys(html), { label: name, href: hrefOf('layout', { id: identifier }) });
  return places;
}

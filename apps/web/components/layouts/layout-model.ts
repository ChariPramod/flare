import type { Workflow } from '../../lib/api';
import type { Entries } from '../content-names';
import { escapeHtml } from '../workflows/compiled';

export type LayoutUse = {
  id: string;
  name: string;
  status: 'active' | 'inactive';
  version: number;
};
export type SavedLayout = {
  version: number;
  html: string;
  translations: boolean;
  created_at?: string;
};
export type Layout = {
  id: string;
  identifier: string;
  name: string;
  current_version: number;
  versions: SavedLayout[];
};

export const bodySlot = '{{{body}}}';
export const samplePerson = {
  subscriberId: 'sample',
  firstName: 'Awa',
  lastName: 'Sample',
  email: 'awa@example.com',
  phone: '+2250100000000',
};

export const onVersion = (workflow: Workflow, layout: string, version: number): Workflow => ({
  ...workflow,
  steps: workflow.steps.map((step) =>
    step.controlValues.layoutIdentifier === layout
      ? { ...step, controlValues: { ...step.controlValues, layoutVersion: version } }
      : step,
  ),
});

export const withoutLayouts = (workflow: Workflow): Workflow => ({
  ...workflow,
  steps: workflow.steps.map((step) => ({
    ...step,
    controlValues: Object.fromEntries(
      Object.entries(step.controlValues).filter(
        ([key]) => key !== 'layoutIdentifier' && key !== 'layoutVersion',
      ),
    ),
  })),
});

export const translated = (html: string, texts: Entries) =>
  html.replace(/{{{?\s*t\.([^\s}|]+)\s*}?}}/g, (written, key: string) =>
    texts[key] === undefined ? written : escapeHtml(texts[key]),
  );

export const inFrame = (html: string, body: string) => html.replace(bodySlot, () => body);

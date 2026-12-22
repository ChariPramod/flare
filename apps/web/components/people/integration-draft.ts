import { isEmptyLogic, readRules, writeRules, type Rules } from '../workflows/condition';
import type { Integration } from './providers';

export type IntegrationDraft = {
  name: string;
  active: boolean;
  primary: boolean;
  priority: number;
  rules: Rules | null;
  credentials: Record<string, string | null | undefined>;
};

export const savedRules = ({ conditions }: Integration) =>
  isEmptyLogic(conditions) ? null : (readRules(conditions) ?? null);
export const hasCustomCondition = (row: Integration) =>
  !isEmptyLogic(row.conditions) && !savedRules(row);

export const draftOf = (row: Integration): IntegrationDraft => ({
  name: row.name,
  active: row.active,
  primary: row.is_primary,
  priority: row.priority,
  rules: savedRules(row),
  credentials: {},
});

export function integrationChange(row: Integration, draft: IntegrationDraft) {
  const name = draft.name.trim();
  const primary = draft.primary && draft.active;
  const before = savedRules(row);
  const rulesChanged = JSON.stringify(before) !== JSON.stringify(draft.rules);
  const credentials = Object.fromEntries(
    Object.entries(draft.credentials)
      .map(([key, value]) => [key, value?.trim() ?? value] as const)
      .filter(([, value]) => value !== '' && value !== undefined),
  );
  return {
    ...(name !== row.name && { name }),
    ...(draft.active !== row.active && { active: draft.active }),
    ...(primary !== row.is_primary && { primary }),
    ...(draft.priority !== row.priority && { priority: draft.priority }),
    ...(rulesChanged && { condition: draft.rules && writeRules(draft.rules) }),
    ...(Object.keys(credentials).length > 0 && { credentials }),
  };
}

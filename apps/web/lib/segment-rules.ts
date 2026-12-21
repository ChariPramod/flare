export type FieldKind = 'string' | 'number' | 'boolean' | 'date' | 'subscription';
export type RuleOperator = 'eq' | 'neq' | 'contains' | 'gt' | 'lt' | 'exists';
export type Rule = {
  field: string;
  op: RuleOperator;
  value?: string | number | boolean | null;
};
export type SegmentDefinition = { mode: 'all' | 'any'; rules: Rule[] };
export type SegmentField = { id: string; label: string; kind: FieldKind };
export type CustomField = { name: string; type: string };

export const maxRules = 20;
const names: Record<RuleOperator, string> = {
  eq: 'is',
  neq: 'is not',
  contains: 'contains',
  gt: 'is more than',
  lt: 'is less than',
  exists: 'is filled in',
};
const operators: Record<FieldKind, RuleOperator[]> = {
  string: ['eq', 'neq', 'contains'],
  number: ['eq', 'neq', 'gt', 'lt'],
  boolean: ['eq', 'neq'],
  date: ['eq', 'neq'],
  subscription: ['eq'],
};

export function segmentFields(custom: CustomField[]): SegmentField[] {
  return [
    { id: 'email', label: 'Email', kind: 'string' },
    { id: 'first_name', label: 'First name', kind: 'string' },
    { id: 'last_name', label: 'Last name', kind: 'string' },
    { id: 'unsubscribed', label: 'Subscription', kind: 'subscription' },
    ...custom.map(({ name, type }) => ({
      id: `properties.${name}`,
      label: name,
      kind: type as FieldKind,
    })),
  ];
}
export function fieldOf(fields: SegmentField[], id: string): SegmentField {
  return (
    fields.find((field) => field.id === id) ?? {
      id,
      label: `${id.replace('properties.', '')} (deleted)`,
      kind: 'string',
    }
  );
}
export function operatorsOf(field: SegmentField, current?: RuleOperator) {
  const allowed = [
    ...operators[field.kind],
    ...(field.id.startsWith('properties.') ? (['exists'] as const) : []),
  ];
  if (current && !allowed.includes(current)) allowed.push(current);
  return allowed.map((id) => ({ id, label: names[id] }));
}
export function newRule(field: SegmentField): Rule {
  const value = { string: '', number: '', boolean: true, date: '', subscription: false }[
    field.kind
  ];
  return { field: field.id, op: field.kind === 'string' ? 'contains' : 'eq', value };
}
export function withOperator(rule: Rule, op: RuleOperator, field: SegmentField): Rule {
  if (op === 'exists') return { field: rule.field, op };
  return { ...rule, op, value: rule.value ?? newRule(field).value };
}
export function cleanRule(rule: Rule, field: SegmentField): Rule | undefined {
  if (rule.op === 'exists') return { field: rule.field, op: rule.op };
  if (typeof rule.value === 'boolean') return rule;
  const text = String(rule.value ?? '').trim();
  if (!text) return undefined;
  if (field.kind === 'number' && rule.op !== 'contains') {
    const number = Number(text);
    return Number.isFinite(number) ? { ...rule, value: number } : undefined;
  }
  return { ...rule, value: field.id === 'email' ? text.toLowerCase() : text };
}
export function cleanSegment(
  segment: SegmentDefinition,
  fields: SegmentField[],
): SegmentDefinition | undefined {
  const rules = segment.rules.map((rule) => cleanRule(rule, fieldOf(fields, rule.field)));
  if (!rules.length || rules.includes(undefined)) return undefined;
  return { mode: segment.mode, rules: rules as Rule[] };
}
function describeRule(rule: Rule, fields: SegmentField[]) {
  const field = fieldOf(fields, rule.field);
  if (field.kind === 'subscription')
    return (rule.value === true) === (rule.op === 'eq') ? 'is unsubscribed' : 'is subscribed';
  if (rule.op === 'exists') return `${field.label} is filled in`;
  const value = typeof rule.value === 'boolean' ? (rule.value ? 'yes' : 'no') : `“${rule.value}”`;
  return `${field.label} ${names[rule.op]} ${value}`;
}
export function describeSegment(segment: SegmentDefinition, fields: SegmentField[]) {
  if (!segment.rules.length) return segment.mode === 'any' ? 'Nobody' : 'Everyone';
  return segment.rules
    .map((rule) => describeRule(rule, fields))
    .join(segment.mode === 'any' ? ' or ' : ' and ');
}
export function fieldName(label: string) {
  return label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+|_+$/g, '')
    .slice(0, 64);
}

export type Operator =
  'is' | 'is-not' | 'more' | 'at-least' | 'less' | 'at-most' | 'contains' | 'set' | 'not-set';
export type Literal = string | number | boolean | null;
export type Rule = { path: string; operator: Operator; value: Literal };
export type Join = 'and' | 'or';
export type Rules = { join: Join; rules: Rule[] };
export type Mode = 'only' | 'skip';

type Json = Record<string, unknown>;

export const operators: { value: Operator; label: string; words: string }[] = [
  { value: 'is', label: 'is', words: 'is' },
  { value: 'is-not', label: 'is not', words: 'is not' },
  { value: 'more', label: 'is more than', words: 'is more than' },
  { value: 'at-least', label: 'is at least', words: 'is at least' },
  { value: 'less', label: 'is less than', words: 'is less than' },
  { value: 'at-most', label: 'is at most', words: 'is at most' },
  { value: 'contains', label: 'contains', words: 'contains' },
  { value: 'set', label: 'has a value', words: 'has a value' },
  { value: 'not-set', label: 'has no value', words: 'has no value' },
];

const compared: Record<string, Operator> = {
  '==': 'is',
  '===': 'is',
  '!=': 'is-not',
  '!==': 'is-not',
  '>': 'more',
  '>=': 'at-least',
  '<': 'less',
  '<=': 'at-most',
};
const symbols: Partial<Record<Operator, string>> = {
  is: '==',
  'is-not': '!=',
  more: '>',
  'at-least': '>=',
  less: '<',
  'at-most': '<=',
};

export const takesValue = (operator: Operator) => operator !== 'set' && operator !== 'not-set';

const isObject = (value: unknown): value is Json =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isLiteral = (value: unknown): value is Literal =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value);
const list = (value: unknown) => (Array.isArray(value) ? (value as unknown[]) : [value]);

function only(value: unknown): [string, unknown] | undefined {
  if (!isObject(value)) return undefined;
  const entries = Object.entries(value);
  return entries.length === 1 ? entries[0] : undefined;
}

function pathOf(value: unknown) {
  const found = only(value);
  if (found?.[0] !== 'var') return undefined;
  const [path, ...rest] = list(found[1]);
  return typeof path === 'string' && path && !rest.length ? path : undefined;
}

function readRule(expression: unknown): Rule | undefined {
  const found = only(expression);
  if (!found) return undefined;
  const [name, raw] = found;
  const parts = list(raw);
  if (name === '!' || name === '!!') {
    const path = parts.length === 1 ? pathOf(parts[0]) : undefined;
    return path ? { path, operator: name === '!' ? 'not-set' : 'set', value: '' } : undefined;
  }
  if (parts.length !== 2) return undefined;
  if (name === 'in') {
    const path = pathOf(parts[1]);
    return path && isLiteral(parts[0])
      ? { path, operator: 'contains', value: parts[0] }
      : undefined;
  }
  const operator = compared[name];
  const path = pathOf(parts[0]);
  return operator && path && isLiteral(parts[1]) ? { path, operator, value: parts[1] } : undefined;
}

export function readRules(expression: unknown): Rules | undefined {
  const found = only(expression);
  if (found && (found[0] === 'and' || found[0] === 'or') && Array.isArray(found[1])) {
    const rules = found[1].map(readRule);
    return rules.length && rules.every((rule) => rule !== undefined)
      ? { join: found[0], rules }
      : undefined;
  }
  const rule = readRule(expression);
  return rule && { join: 'and', rules: [rule] };
}

function writeRule({ path, operator, value }: Rule): Json {
  if (operator === 'set') return { '!!': [{ var: path }] };
  if (operator === 'not-set') return { '!': [{ var: path }] };
  if (operator === 'contains') return { in: [value, { var: path }] };
  return { [symbols[operator]!]: [{ var: path }, value] };
}

export function writeRules({ join, rules }: Rules): Json {
  return rules.length === 1 ? writeRule(rules[0]!) : { [join]: rules.map(writeRule) };
}

export function readSkip(skip: unknown): ({ mode: Mode } & Rules) | undefined {
  const found = only(skip);
  if (!found) return undefined;
  const [name, raw] = found;
  if (name === '!=' || name === '!==') {
    const rule = readRule(skip);
    return rule && { mode: 'only', join: 'and', rules: [{ ...rule, operator: 'is' }] };
  }
  if (name === '!') {
    const parts = list(raw);
    const inner = parts.length === 1 ? readRules(parts[0]) : undefined;
    if (inner) return { mode: 'only', ...inner };
    const path = parts.length === 1 ? pathOf(parts[0]) : undefined;
    return path
      ? { mode: 'only', join: 'and', rules: [{ path, operator: 'set', value: '' }] }
      : undefined;
  }
  const rules = readRules(skip);
  return rules && { mode: 'skip', ...rules };
}

export function writeSkip(mode: Mode, rules: Rules): Json {
  const [first] = rules.rules;
  if (mode === 'skip')
    return rules.rules.length === 1 && ['is-not', 'not-set'].includes(first!.operator)
      ? { and: [writeRule(first!)] }
      : writeRules(rules);
  if (rules.rules.length === 1 && first!.operator === 'is')
    return writeRule({ ...first!, operator: 'is-not' });
  if (rules.rules.length === 1 && first!.operator === 'set')
    return writeRule({ ...first!, operator: 'not-set' });
  return { '!': writeRules(rules) };
}

const wordsFor = new Map(operators.map(({ value, words }) => [value, words]));

export function ruleText({ path, operator, value }: Rule) {
  const text = `${path} ${wordsFor.get(operator)}`;
  if (!takesValue(operator)) return text;
  return `${text} ${value === '' ? '“”' : String(value)}`;
}

export const rulesText = ({ join, rules }: Rules) => rules.map(ruleText).join(` ${join} `);

export const isEmptyLogic = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === false ||
  (isObject(value) && !Object.keys(value).length);

export function skipText(skip: unknown) {
  if (isEmptyLogic(skip)) return undefined;
  const found = readSkip(skip);
  if (!found) return 'Has a custom condition';
  return `${found.mode === 'only' ? 'Only if' : 'Skipped if'} ${rulesText(found)}`;
}

export function toLiteral(text: string, type?: string): Literal {
  if ((type === 'number' || type === 'integer') && text.trim() && Number.isFinite(Number(text)))
    return Number(text);
  if (type === 'boolean' && (text === 'true' || text === 'false')) return text === 'true';
  return text;
}

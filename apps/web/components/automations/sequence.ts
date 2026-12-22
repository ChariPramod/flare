import { isEmptyLogic, readRules, rulesText } from '../workflows/condition';
import { insertAt, kindName, lengthText } from '../workflows/steps';

export type Branch = 'next' | 'then' | 'else' | 'on_timeout';
export type Target = string | null;
export type SequenceStep = {
  id: string;
  name: string;
  type: string;
  next?: Target;
  then?: Target;
  else?: Target;
  on_timeout?: Target;
  seconds?: number;
  timeout_seconds?: number;
  event?: string;
  from?: string;
  template_id?: string;
  template_version?: number;
  condition?: unknown;
};
export type Definition = { trigger: string; entry: Target; steps: SequenceStep[] };
export type Place = { from: string | null; branch: Branch };
export type Path = { place: Place; label?: string; tree?: Tree; joins?: string };
export type Tree = { step: SequenceStep; paths: Path[] };

export const triggerId = 'trigger:event';
export const maxSteps = 50;
export const maxSeconds = 31_536_000;

export const sequenceKinds = [
  {
    type: 'send_email',
    name: 'Send an email',
    description: 'One of your templates.',
    group: 'Messages',
  },
  { type: 'wait', name: 'Wait', description: 'Pause before the next step.', group: 'Flow' },
  {
    type: 'condition',
    name: 'Condition',
    description: 'Take one path or the other.',
    group: 'Flow',
  },
  {
    type: 'wait_for_event',
    name: 'Wait for an event',
    description: 'Go on when something happens.',
    group: 'Flow',
  },
];

const shared = ['id', 'name', 'type'];
const parts: Record<string, string[]> = {
  send_email: [...shared, 'from', 'template_id', 'template_version', 'next'],
  wait: [...shared, 'seconds', 'next'],
  wait_for_event: [...shared, 'event', 'timeout_seconds', 'next', 'on_timeout'],
  condition: [...shared, 'condition', 'then', 'else'],
};
export const isPlain = (definition: Definition) =>
  definition.steps.every((step) =>
    Object.keys(step).every((key) => parts[step.type]?.includes(key)),
  );

export const branchesOf = ({ type }: SequenceStep): Branch[] =>
  type === 'condition'
    ? ['then', 'else']
    : type === 'wait_for_event'
      ? ['next', 'on_timeout']
      : ['next'];

const branchNames: Record<string, string> = {
  'condition:then': 'Yes',
  'condition:else': 'No',
  'wait_for_event:next': 'It arrives',
  'wait_for_event:on_timeout': 'Time is up',
};
export const branchName = ({ type }: SequenceStep, branch: Branch) =>
  branchNames[`${type}:${branch}`];

const find = ({ steps }: Definition, id: Target | undefined) =>
  steps.find((step) => step.id === id);

export const targetAt = (definition: Definition, { from, branch }: Place): Target =>
  from === null ? definition.entry : (find(definition, from)?.[branch] ?? null);

export const changeStep = (
  definition: Definition,
  id: string,
  change: Partial<SequenceStep>,
): Definition => ({
  ...definition,
  steps: definition.steps.map((step) => (step.id === id ? { ...step, ...change } : step)),
});

export const linkTo = (definition: Definition, { from, branch }: Place, to: Target): Definition =>
  from === null ? { ...definition, entry: to } : changeStep(definition, from, { [branch]: to });

export function placesTo(definition: Definition, id: string): Place[] {
  return [
    ...(definition.entry === id ? [{ from: null, branch: 'next' as const }] : []),
    ...definition.steps.flatMap((step) =>
      branchesOf(step)
        .filter((branch) => step[branch] === id)
        .map((branch) => ({ from: step.id, branch })),
    ),
  ];
}

export function reachable(definition: Definition, from: Target = definition.entry) {
  const seen = new Set<string>();
  const visit = (id: Target | undefined) => {
    const step = find(definition, id);
    if (!step || seen.has(step.id)) return;
    seen.add(step.id);
    branchesOf(step).forEach((branch) => visit(step[branch]));
  };
  visit(from);
  return seen;
}

const followers = (definition: Definition, id: string) => {
  const seen = reachable(definition, id);
  seen.delete(id);
  return seen;
};

export const possibleTargets = (definition: Definition, id: string) =>
  definition.steps.filter((step) => step.id !== id && !followers(definition, step.id).has(id));

const freshId = () => `step-${crypto.randomUUID().slice(0, 8)}`;

export function newStep(
  type: string,
  { from = '', template }: { from?: string; template?: { id: string; current_version: number } },
): SequenceStep {
  const start = {
    id: freshId(),
    name: sequenceKinds.find((kind) => kind.type === type)?.name ?? kindName(type),
    type,
  };
  if (type === 'condition')
    return {
      ...start,
      condition: { '==': [{ var: 'event.plan' }, 'paid'] },
      then: null,
      else: null,
    };
  if (type === 'wait_for_event')
    return { ...start, event: 'purchased', timeout_seconds: 86_400, next: null, on_timeout: null };
  if (type === 'wait') return { ...start, seconds: 3600, next: null };
  return {
    ...start,
    from,
    template_id: template?.id ?? '',
    template_version: template?.current_version ?? 1,
    next: null,
  };
}

export function insertStep(definition: Definition, place: Place, step: SequenceStep): Definition {
  const [first] = branchesOf(step);
  const linked = { ...step, [first!]: targetAt(definition, place) };
  const before = definition.steps.findIndex(({ id }) => id === place.from);
  return linkTo(
    { ...definition, steps: insertAt(definition.steps, before + 1, linked) },
    place,
    step.id,
  );
}

export function removeStep(definition: Definition, id: string): Definition {
  const step = find(definition, id);
  if (!step) return definition;
  const heir = branchesOf(step)
    .map((branch) => step[branch] ?? null)
    .find((target) => target !== null);
  const before = reachable(definition);
  let next = placesTo(definition, id).reduce(
    (now, place) => linkTo(now, place, heir ?? null),
    definition,
  );
  const after = reachable(next);
  next = {
    ...next,
    steps: next.steps.filter(
      (item) => item.id !== id && (after.has(item.id) || !before.has(item.id)),
    ),
  };
  return next;
}

const isLine = (step?: SequenceStep) => Boolean(step) && branchesOf(step!).length === 1;

export function stepAbove(definition: Definition, id: string) {
  const [place, ...others] = placesTo(definition, id);
  if (!place || others.length || place.from === null) return undefined;
  const above = find(definition, place.from);
  return isLine(above) && isLine(find(definition, id)) ? above : undefined;
}

export function stepBelow(definition: Definition, id: string) {
  const below = find(definition, find(definition, id)?.next);
  return below && stepAbove(definition, below.id)?.id === id ? below : undefined;
}

export function moveUp(definition: Definition, id: string): Definition {
  const above = stepAbove(definition, id);
  const step = find(definition, id);
  if (!above || !step) return definition;
  const moved = placesTo(definition, above.id).reduce(
    (now, place) => linkTo(now, place, id),
    definition,
  );
  return changeStep(changeStep(moved, above.id, { next: step.next ?? null }), id, {
    next: above.id,
  });
}

export const canCopy = isLine;

export function copyStep(definition: Definition, id: string) {
  const step = find(definition, id);
  if (!isLine(step)) return undefined;
  const copy = { ...step!, id: freshId(), name: `${step!.name} copy`.slice(0, 120) };
  return {
    id: copy.id,
    definition: insertStep(definition, { from: id, branch: 'next' }, copy),
  };
}

export function treesOf(definition: Definition) {
  const seen = new Set<string>();
  const follow = (place: Place, label?: string): Path => {
    const target = targetAt(definition, place);
    const step = find(definition, target);
    if (!step) return { place, label };
    if (seen.has(step.id)) return { place, label, joins: step.id };
    return { place, label, tree: grow(step) };
  };
  const grow = (step: SequenceStep): Tree => {
    seen.add(step.id);
    return {
      step,
      paths: branchesOf(step).map((branch) =>
        follow({ from: step.id, branch }, branchName(step, branch)),
      ),
    };
  };
  const main = follow({ from: null, branch: 'next' });
  const loose: Tree[] = [];
  const lost = definition.steps.filter(({ id }) => !seen.has(id));
  const roots = lost.filter(({ id }) => !placesTo(definition, id).length);
  for (const step of [...roots, ...lost]) if (!seen.has(step.id)) loose.push(grow(step));
  return { main, loose };
}

const sizes = [
  ['weeks', 604_800],
  ['days', 86_400],
  ['hours', 3600],
  ['minutes', 60],
  ['seconds', 1],
] as const;
export type Unit = (typeof sizes)[number][0];
export const waitUnits = sizes.map(([unit]) => unit).reverse();
export const unitSeconds = (unit: Unit) => sizes.find(([name]) => name === unit)![1];

export function splitSeconds(seconds: number): { amount: number; unit: Unit } {
  const [unit, size] = sizes.find(([, length]) => seconds >= length && seconds % length === 0) ?? [
    'seconds' as const,
    1,
  ];
  return { amount: seconds / size, unit };
}

export function secondsText(seconds: unknown) {
  const { amount, unit } = splitSeconds(Number(seconds) || 0);
  return lengthText(amount, unit);
}

export function stepSummary(step: SequenceStep, templates: Map<string, string>) {
  switch (step.type) {
    case 'send_email':
      return step.template_id
        ? `Sends “${templates.get(step.template_id) ?? 'a template'}”`
        : 'No template yet';
    case 'wait': {
      const length = secondsText(step.seconds);
      return length ? `Waits ${length}` : 'No time set yet';
    }
    case 'wait_for_event':
      return `Waits for ${step.event || 'an event'}, at most ${secondsText(step.timeout_seconds) ?? 'no time'}`;
    case 'condition': {
      if (isEmptyLogic(step.condition)) return 'No condition yet';
      const rules = readRules(step.condition);
      return rules ? `If ${rulesText(rules)}` : 'Has a custom condition';
    }
    default:
      return 'Made with the API';
  }
}

const eventPattern = /^[a-z][a-z0-9_.-]{0,99}$/;
export const isEventName = (name: string) => eventPattern.test(name);
export const eventHelp = 'Small letters, numbers, dots, - and _.';
const inTime = (seconds: unknown) =>
  typeof seconds === 'number' && seconds >= 1 && seconds <= maxSeconds;

export function stepProblem(step: SequenceStep, connected: boolean): string | undefined {
  if (!connected) return 'Not connected';
  if (!step.name.trim()) return 'Needs a name';
  if (step.type === 'send_email') {
    if (!step.template_id) return 'Choose a template';
    if ((step.from ?? '').trim().length < 3) return 'Add a “From” address';
  }
  if (step.type === 'wait' && !inTime(step.seconds)) return 'Set how long to wait';
  if (step.type === 'wait_for_event') {
    if (!isEventName(step.event ?? '')) return 'Name the event';
    if (!inTime(step.timeout_seconds)) return 'Set how long to wait';
  }
  if (step.type === 'condition') {
    if (isEmptyLogic(step.condition)) return 'Set the condition';
    if (readRules(step.condition)?.rules.some(({ path }) => !path)) return 'Finish the condition';
  }
  return undefined;
}

export function problemsOf(definition: Definition) {
  const connected = reachable(definition);
  const problems = new Map<string, string>();
  if (!isEventName(definition.trigger)) problems.set(triggerId, 'Name the event');
  for (const step of definition.steps) {
    const problem = stepProblem(step, connected.has(step.id));
    if (problem) problems.set(step.id, problem);
  }
  return problems;
}

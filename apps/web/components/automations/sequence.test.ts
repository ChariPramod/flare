import { describe, expect, it } from 'vitest';
import {
  copyStep,
  insertStep,
  isPlain,
  linkTo,
  moveUp,
  possibleTargets,
  problemsOf,
  reachable,
  removeStep,
  splitSeconds,
  stepAbove,
  stepBelow,
  stepSummary,
  treesOf,
  type Definition,
  type SequenceStep,
} from './sequence';

const wait = (id: string, next: string | null): SequenceStep => ({
  id,
  name: id,
  type: 'wait',
  seconds: 60,
  next,
});
const fork = (id: string, yes: string | null, no: string | null): SequenceStep => ({
  id,
  name: id,
  type: 'condition',
  condition: { '==': [{ var: 'event.plan' }, 'pro'] },
  then: yes,
  else: no,
});
const line: Definition = {
  trigger: 'signed_up',
  entry: 'a',
  steps: [wait('a', 'b'), wait('b', 'c'), wait('c', null)],
};
const branched: Definition = {
  trigger: 'signed_up',
  entry: 'a',
  steps: [
    wait('a', 'f'),
    fork('f', 'yes', 'no'),
    wait('yes', 'end'),
    wait('no', 'end'),
    wait('end', null),
  ],
};

describe('a sequence', () => {
  it('inserts a step on the path that was chosen', () => {
    const start = insertStep(line, { from: null, branch: 'next' }, wait('new', null));
    expect(start.entry).toBe('new');
    expect(start.steps.find(({ id }) => id === 'new')!.next).toBe('a');
    const no = insertStep(branched, { from: 'f', branch: 'else' }, fork('g', null, null));
    expect(no.steps.find(({ id }) => id === 'f')!.else).toBe('g');
    expect(no.steps.find(({ id }) => id === 'g')).toMatchObject({ then: 'no', else: null });
  });

  it('closes the gap when a step goes, and drops only what nothing leads to any more', () => {
    expect(removeStep(line, 'b').steps.map(({ id, next }) => [id, next])).toEqual([
      ['a', 'c'],
      ['c', null],
    ]);
    const rest = removeStep(branched, 'f');
    expect(rest.steps.map(({ id }) => id)).toEqual(['a', 'yes', 'end']);
    expect(rest.steps[0]!.next).toBe('yes');
  });

  it('moves a step only along a straight line', () => {
    const moved = moveUp(line, 'b');
    expect(moved.entry).toBe('b');
    expect(moved.steps.map(({ id, next }) => [id, next])).toEqual([
      ['a', 'c'],
      ['b', 'a'],
      ['c', null],
    ]);
    expect(stepAbove(branched, 'yes')).toBeUndefined();
    expect(stepAbove(branched, 'end')).toBeUndefined();
    expect(stepBelow(line, 'a')?.id).toBe('b');
    expect(moveUp(branched, 'yes')).toBe(branched);
  });

  it('copies a step right after it', () => {
    const copy = copyStep(line, 'a')!;
    expect(copy.definition.steps.map(({ id }) => id)).toEqual(['a', copy.id, 'b', 'c']);
    expect(copy.definition.steps[1]).toMatchObject({ name: 'a copy', next: 'b' });
    expect(copyStep(branched, 'f')).toBeUndefined();
  });

  it('offers no target that would make a loop', () => {
    expect(possibleTargets(branched, 'yes').map(({ id }) => id)).toEqual(['no', 'end']);
  });

  it('draws a joined step once and keeps lost steps in sight', () => {
    const { main } = treesOf(branched);
    const paths = main.tree!.paths[0]!.tree!.paths;
    expect(paths.map(({ label }) => label)).toEqual(['Yes', 'No']);
    expect(paths[0]!.tree!.paths[0]!.tree!.step.id).toBe('end');
    expect(paths[1]!.tree!.paths[0]).toMatchObject({ joins: 'end' });
    const cut = linkTo(line, { from: 'a', branch: 'next' }, null);
    expect(treesOf(cut).loose.map(({ step }) => step.id)).toEqual(['b']);
    expect([...reachable(cut)]).toEqual(['a']);
    expect([...problemsOf(cut)]).toEqual([
      ['b', 'Not connected'],
      ['c', 'Not connected'],
    ]);
  });

  it('names what is still missing', () => {
    const email = { ...wait('m', null), type: 'send_email', seconds: undefined, from: '' };
    expect(
      problemsOf({ trigger: 'Bad name', entry: 'm', steps: [{ ...email, template_id: 't' }] }),
    ).toEqual(
      new Map([
        ['trigger:event', 'Name the event'],
        ['m', 'Add a “From” address'],
      ]),
    );
  });

  it('says a wait in the largest unit that fits', () => {
    expect(splitSeconds(7200)).toEqual({ amount: 2, unit: 'hours' });
    expect(splitSeconds(90)).toEqual({ amount: 90, unit: 'seconds' });
    expect(stepSummary(wait('a', null), new Map())).toBe('Waits 1 minute');
    expect(stepSummary(fork('f', null, null), new Map())).toBe('If event.plan is pro');
  });

  it('knows a step it cannot edit', () => {
    expect(isPlain(branched)).toBe(true);
    expect(isPlain({ ...line, steps: [{ ...wait('a', null), type: 'webhook' }] })).toBe(false);
  });
});

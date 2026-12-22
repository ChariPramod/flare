import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChoiceCard, ChoiceCards } from './choice-card';
import { Stepper } from './stepper';
import { Switch } from './switch';
import { Tab, Tabs, TabsList } from './tabs';
import { useChosen } from './use-chosen';

const steps = [{ label: 'Write' }, { label: 'Recipients' }, { label: 'Send' }];
const count = (markup: string, part: string) => markup.split(part).length - 1;

function Probe({ value, first }: { value?: string; first: string }) {
  const [chosen] = useChosen(value, first);
  return createElement('i', null, chosen);
}

describe('useChosen', () => {
  const read = (value: string | undefined, first: string) =>
    renderToStaticMarkup(createElement(Probe, { value, first }));
  it('starts from the default when nobody holds the value', () => {
    expect(read(undefined, 'a')).toBe('<i>a</i>');
  });
  it('follows the value it is given, an empty one too', () => {
    expect(read('b', 'a')).toBe('<i>b</i>');
    expect(read('', 'a')).toBe('<i></i>');
  });
});

describe('stepper', () => {
  const draw = (current: number, invalid = false) =>
    renderToStaticMarkup(
      createElement(Stepper, { label: 'New campaign', steps, current, invalid }),
    );
  it('marks what is done, where you are and what is left', () => {
    const markup = draw(1);
    expect(markup.match(/data-state="(complete|current|upcoming)"/g)).toEqual([
      'data-state="complete"',
      'data-state="current"',
      'data-state="upcoming"',
    ]);
    expect(count(markup, 'aria-current="step"')).toBe(1);
    expect(count(markup, ', done')).toBe(1);
  });
  it('shows every step as done past the last one', () => {
    const markup = draw(3);
    expect(count(markup, 'data-state="complete"')).toBe(3);
    expect(markup).not.toContain('aria-current');
  });
  it('says which step needs attention, only on the current one', () => {
    expect(count(draw(1, true), ', needs attention')).toBe(1);
    expect(draw(1)).not.toContain('needs attention');
  });
});

describe('switch', () => {
  const draw = (props: { description?: string; error?: string; invalid?: boolean }) =>
    renderToStaticMarkup(createElement(Switch, { label: 'Own domain', ...props }));
  it('puts the message in the place of the description and is invalid', () => {
    const markup = draw({ description: 'Send from your address.', error: 'Verify it first.' });
    expect(markup).toContain('Verify it first.');
    expect(markup).not.toContain('Send from your address.');
    expect(markup).toContain('aria-invalid="true"');
  });
  it('is valid without one', () => {
    expect(draw({ description: 'Send from your address.' })).not.toContain('aria-invalid');
  });
});

describe('choice cards', () => {
  const cards: ReactNode[] = ['a', 'b'].map((value) =>
    createElement(ChoiceCard, { key: value, value, title: `Card ${value}` }),
  );
  it('has one mark on each card and one chosen card', () => {
    const markup = renderToStaticMarkup(
      createElement(ChoiceCards, { label: 'Kind', defaultValue: 'b' }, cards),
    );
    expect(count(markup, 'data-kind="radio"')).toBe(2);
    expect(count(markup, 'aria-checked="true"')).toBe(1);
    expect(markup.indexOf('aria-checked="false"')).toBeLessThan(
      markup.indexOf('aria-checked="true"'),
    );
  });
});

describe('tabs', () => {
  const draw = (variant?: 'line' | 'pill') =>
    renderToStaticMarkup(
      createElement(
        Tabs,
        { defaultValue: 'a', variant },
        createElement(TabsList, { label: 'People' }, createElement(Tab, { value: 'a' }, 'All')),
      ),
    );
  it('is a line unless asked for the pill', () => {
    expect(draw()).toContain('data-variant="line"');
    expect(draw('pill')).toContain('data-variant="pill"');
    expect(draw('pill')).not.toContain('data-variant="line"');
  });
});

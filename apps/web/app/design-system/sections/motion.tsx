'use client';

import { Check, Copy, Menu, Minus, Moon, Plus, Send, Sun, X, type LucideIcon } from 'lucide-react';
import * as m from 'motion/react-m';
import { useState, type ReactNode } from 'react';
import {
  AnimatedNumber,
  IconSwap,
  Magnetic,
  SlidingHighlight,
  Stagger,
  durations,
  springAt,
  springLengths,
  springs as springConfigs,
  useMotionFeatures,
  useSprings,
  type SpringName,
} from '../../../components/ds/motion';
import { developerGroups, menuGroups } from '../../../components/navigation';
import { Specimen, State } from '../specimen';
import styles from './motion.module.css';

const durationUses = {
  1: 'Press, row hover',
  2: 'Button colour, menus, tooltips, checkbox',
  3: 'Dialog, accordion, banner',
  4: 'Tab change, digits, any width or height',
  5: 'Drawer, sheet, toast',
  6: 'Chart entrance, first count-up, ring fill',
  exit: 'Menus and tooltips going out, any fade-out',
};
const durationSteps = [1, 2, 3, 4, 5, 6, 'exit'] as const;
const curves = [
  ['ease-panel', [0.2, 0.4, 0.2, 1], 'The main curve: menus, dialogs, width and height'],
  ['ease-soft', [0, 0, 0.2, 1], 'Press, hover, going out'],
  ['ease-out', [0.23, 1, 0.32, 1], 'Reveals, icon and label swaps, digits'],
  ['ease-in-out', [0.77, 0, 0.175, 1], 'Moving while staying on screen'],
  ['ease-drawer', [0.32, 0.72, 0, 1], 'Drawer, sheet, phone panel'],
] as const;
const springUses: [SpringName, string][] = [
  ['slide', 'The highlight between items'],
  ['snap', 'Panel collapse, chart bars'],
  ['soft', 'Letting go after a drag'],
  ['pull', 'Magnetic pull and its return'],
];
const rules = [
  'Ask first whether it should move at all. Things done with the keyboard, or a hundred times a day, do not animate: the command palette opened with the shortcut appears at once, as do keyboard navigation, the keyboard focus ring and shortcut-triggered actions. Hover changes colour only.',
  'Exits are faster than entrances. Never ease-in.',
  'Nothing grows from nothing: popups and dialogs fade and scale from 0.96, with no blur and no travel. Menus, popovers, selects and tooltips grow from their trigger. Dialogs stay centred.',
  'Everything button-like gets scale 0.97 while pressed, 100ms ease-soft (icon buttons 0.95). Not tabs, nav rows, menu items, or rows and cards that navigate.',
  'Animate only transform, opacity, filter and clip-path. Two accepted exceptions, because they run rarely and one at a time: the side panel’s width, and accordion height. Never transition everything.',
  'A new change starts from where the thing is now: use CSS transitions or springs for anything that can be reversed half way (hover, toggle, open and close, the pill); keyframes only for loops.',
  'Lists stagger 30ms per item in and 20ms out, at most 8 items, and never block a click. No motion on page load apart from a chart’s first entrance and a first count-up. Marks inside one chart are one group: they may stagger by 12 to 20ms across every mark, as long as the whole entrance stays under 700ms.',
  'Numbers use tabular figures. When a number changes, only the digits that changed move (0.14em, up for a rise, down for a fall, 260ms).',
  'Theme change: no transition at all.',
  'With reduced motion, keep fades of 100 to 150ms, drop scale, slide, blur, letter and digit movement and every loop except the spinner. Counters and charts show their final state at once.',
  'Hover motion only runs with a pointer that can hover: a mouse or a trackpad.',
  'Loading never flashes: a spinner or skeleton appears only after 300ms of waiting and then stays at least 500ms.',
  'State changes never move the layout: an error replaces the help text in the same line box, a loading button keeps its width, a count keeps its column.',
];
const campaigns = [
  ['December newsletter', 'Newsletter', '8,240'],
  ['Welcome, part one', 'Customers', '3,120'],
  ['Beta: new editor', 'Beta testers', '412'],
  ['Product update', 'Newsletter', '8,190'],
  ['Winter offer', 'Customers', '3,088'],
  ['Survey reminder', 'Beta testers', '405'],
  ['Autumn recap', 'Newsletter', '8,021'],
  ['Changes to billing', 'Customers', '2,964'],
];

function springPath(name: SpringName) {
  return Array.from({ length: 61 }, (_, step) => {
    const time = (step / 60) * durations[6];
    return `${step ? 'L' : 'M'}${((step / 60) * 100).toFixed(2)} ${(100 - springAt(name, time) * 80).toFixed(2)}`;
  }).join('');
}

function springValues(name: SpringName) {
  const { stiffness, damping, mass, duration, bounce } = springConfigs[name];
  const values: [string, number | string | undefined][] = [
    ['stiffness', stiffness],
    ['damping', damping],
    ['mass', mass],
    ['duration', duration && `${duration * 1000}ms`],
    ['bounce', bounce],
  ];
  return values.filter(([, value]) => value !== undefined);
}

function Picker({
  label,
  group,
  items,
  kind,
}: {
  label: string;
  group: string;
  items: [string, LucideIcon?][];
  kind: 'segments' | 'tabs' | 'rail' | 'rows';
}) {
  const [chosen, setChosen] = useState(items[0]![0]);
  return (
    <div role="group" aria-label={label} className={styles.picker} data-kind={kind}>
      {items.map(([name, Icon]) => (
        <button
          key={name}
          type="button"
          aria-pressed={name === chosen}
          aria-label={kind === 'rail' ? name : undefined}
          onClick={() => setChosen(name)}
        >
          {name === chosen && <SlidingHighlight group={group} className={styles.highlight} />}
          {Icon && <Icon size={kind === 'rail' ? 18 : 16} aria-hidden="true" />}
          {kind !== 'rail' && name}
        </button>
      ))}
    </div>
  );
}

function SwapButton({
  label,
  icon,
  activeIcon,
}: {
  label: string;
  icon: ReactNode;
  activeIcon: ReactNode;
}) {
  const [active, setActive] = useState(false);
  return (
    <button
      type="button"
      className={`icon-button raised pressable ${styles.iconButton}`}
      aria-label={label}
      aria-pressed={active}
      onClick={() => setActive(!active)}
    >
      <IconSwap active={active} icon={icon} activeIcon={activeIcon} />
    </button>
  );
}

function GrowingCount() {
  const [count, setCount] = useState(8240);
  return (
    <div className={styles.stepper}>
      <AnimatedNumber value={count} className={styles.stat} />
      <button
        type="button"
        className={`icon-button raised compact pressable ${styles.iconButton}`}
        aria-label="Add 36 contacts"
        onClick={() => setCount(count + 36)}
      >
        <Plus size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

function Counter({ start, step }: { start: number; step: number }) {
  const [count, setCount] = useState(start);
  return (
    <div className={styles.stepper}>
      <button
        type="button"
        className={`icon-button raised compact pressable ${styles.iconButton}`}
        aria-label={`Take away ${step}`}
        onClick={() => setCount(count - step)}
      >
        <Minus size={16} aria-hidden="true" />
      </button>
      <AnimatedNumber value={count} motion="change" className={styles.count} />
      <button
        type="button"
        className={`icon-button raised compact pressable ${styles.iconButton}`}
        aria-label={`Add ${step}`}
        onClick={() => setCount(count + step)}
      >
        <Plus size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

export default function Motion() {
  const springs = useSprings();
  useMotionFeatures();
  return (
    <>
      <Specimen
        title="Durations"
        description="Seven lengths. All seven dots start together, so the bars read as a clock."
        layout="block"
        replay
      >
        <ul className={styles.durations}>
          {durationSteps.map((step) => (
            <li key={step}>
              <code>duration-{step}</code>
              <span className={styles.track}>
                <span
                  className={styles.bar}
                  style={{ width: `${(durations[step] / durations[6]) * 100}%` }}
                >
                  <i
                    className={styles.traveller}
                    style={{ animationDuration: `var(--duration-${step})` }}
                  />
                </span>
              </span>
              <strong>{durations[step]}ms</strong>
              <span className={styles.use}>{durationUses[step]}</span>
            </li>
          ))}
        </ul>
      </Specimen>
      <Specimen
        title="Curves"
        description="How a movement is spread over its time. The dot below each graph moves with that curve."
        motion="700ms each, to compare them"
        layout="block"
        replay
      >
        <ul className={styles.curves}>
          {curves.map(([name, [x1, y1, x2, y2], use]) => (
            <li key={name}>
              <span className={styles.graph}>
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                  <path
                    d={`M0 100C${x1 * 100} ${100 - y1 * 100} ${x2 * 100} ${100 - y2 * 100} 100 0`}
                  />
                </svg>
                <span className={styles.across}>
                  <i className={styles.up} style={{ animationTimingFunction: `var(--${name})` }} />
                </span>
              </span>
              <span className={styles.line}>
                <i
                  className={styles.traveller}
                  style={{ animationTimingFunction: `var(--${name})` }}
                />
              </span>
              <strong>{name}</strong>
              <code>{[x1, y1, x2, y2].join(', ')}</code>
              <span className={styles.use}>{use}</span>
            </li>
          ))}
        </ul>
      </Specimen>
      <Specimen
        title="Springs"
        description="For things that can be caught half way. The graph shows the first 700ms."
        motion="first dot: motion library · second dot: the CSS form, linear() with its own duration"
        layout="block"
        replay
      >
        <ul className={styles.curves}>
          {springUses.map(([name, use]) => (
            <li key={name}>
              <span className={styles.graph}>
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                  <path className={styles.target} d="M0 20H100" />
                  <path d={springPath(name)} />
                </svg>
              </span>
              <span className={styles.line} data-spring="">
                <m.i
                  className={styles.springDot}
                  initial={{ x: '-100%' }}
                  animate={{ x: '0%' }}
                  transition={springs[name]}
                />
              </span>
              {name === 'soft' ? (
                <span className={styles.noForm} />
              ) : (
                <span className={styles.line} data-spring="">
                  <i
                    className={styles.traveller}
                    style={{
                      animationDuration: `var(--duration-${name})`,
                      animationTimingFunction: `var(--spring-${name})`,
                    }}
                  />
                </span>
              )}
              <strong>{name}</strong>
              <span className={styles.use}>{use}</span>
              <dl className={styles.values}>
                {springValues(name).map(([key, value]) => (
                  <div key={key}>
                    <dt>{key}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
                <div>
                  <dt>{name === 'soft' ? 'CSS form' : `--spring-${name}`}</dt>
                  <dd>{name === 'soft' ? 'none' : `${springLengths[name]}ms`}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      </Specimen>
      <Specimen
        title="Sliding highlight"
        description="One highlight moves to the item you click. Click a second item before the first move ends."
        motion="slide 300ms, no overshoot · from where it is now · instant from the keyboard"
      >
        <State label="Segments">
          <Picker
            label="Campaign status"
            group="gallery-segments"
            kind="segments"
            items={[['All'], ['Drafts'], ['Scheduled'], ['Sent']]}
          />
        </State>
        <State label="Tabs">
          <Picker
            label="Campaign page"
            group="gallery-tabs"
            kind="tabs"
            items={[['Overview'], ['Recipients'], ['Links'], ['Settings']]}
          />
        </State>
        <State label="Rail">
          <Picker
            label="Workspace area"
            group="gallery-rail"
            kind="rail"
            items={developerGroups().map(({ label, Icon }) => [label, Icon])}
          />
        </State>
        <State label="Rows">
          <Picker
            label="Page"
            group="gallery-rows"
            kind="rows"
            items={menuGroups('campaigns')[0]!
              .items.slice(0, 5)
              .map(([, label, Icon]) => [label, Icon])}
          />
        </State>
      </Specimen>
      <Specimen
        title="Counting numbers"
        description="A number counts up once, when it first appears. After that, only the digits that change move: press plus."
        motion="700ms ease-out · final value at once with reduced motion"
        replay
      >
        <State label="Contacts">
          <GrowingCount />
        </State>
        <State label="Open rate">
          <AnimatedNumber
            value={45.2}
            decimals={1}
            unit="%"
            className={styles.stat}
            unitClassName={styles.unit}
          />
        </State>
        <State label="Emails this month">
          <AnimatedNumber
            value={1204}
            unit="/ 5,000"
            className={styles.stat}
            unitClassName={styles.unit}
          />
        </State>
      </Specimen>
      <Specimen
        title="Changing numbers"
        description="For counts that go up and down. Only the digits that changed move: up for a rise, down for a fall."
        motion="260ms ease-out · 0.14em and a fade · commas hold still · the width is reserved"
      >
        <State label="Beta testers">
          <Counter start={412} step={1} />
        </State>
        <State label="Newsletter">
          <Counter start={1187} step={6} />
        </State>
      </Specimen>
      <Specimen
        title="Icon swap"
        description="Two icons trade places in the same spot. Press each button."
        motion="out 150ms ease-out · in 200ms ease-out · opacity 0, blur 4px, scale 0.7"
      >
        <State label="Copy, done">
          <SwapButton label="Copy" icon={<Copy size={18} />} activeIcon={<Check size={18} />} />
        </State>
        <State label="Light, dark">
          <SwapButton label="Theme" icon={<Sun size={18} />} activeIcon={<Moon size={18} />} />
        </State>
        <State label="Menu, close">
          <SwapButton label="Menu" icon={<Menu size={18} />} activeIcon={<X size={18} />} />
        </State>
      </Specimen>
      <Specimen
        title="Magnetic"
        description="Only for a few rare, important actions. Bring the pointer close, then move away."
        motion="pull 280ms there and back · 0.2 of the distance, fading over 16px · at most 6px sideways, 4px up or down · label 2px more"
      >
        <State label="From 16px outside its edge">
          <span className={styles.field}>
            <Magnetic>
              <button type="button" className="button primary large pressable">
                <span data-magnetic-label="">
                  <Send size={18} aria-hidden="true" />
                  Create campaign
                </span>
              </button>
            </Magnetic>
          </span>
        </State>
        <State label="Disabled: stays put">
          <span className={styles.field}>
            <Magnetic disabled>
              <button type="button" className="button primary large pressable" disabled>
                <span data-magnetic-label="">Create campaign</span>
              </button>
            </Magnetic>
          </span>
        </State>
      </Specimen>
      <Specimen
        title="Stagger"
        description="Rows arrive one after the other, the first time a list appears and never again."
        motion="200ms ease-out · 4px rise · 30ms apart · at most 8"
        layout="block"
        replay
      >
        <Stagger as="ul" className={styles.list}>
          {campaigns.map(([name, list, sent]) => (
            <li key={name}>
              <strong>{name}</strong>
              <span>{list}</span>
              <code>{sent}</code>
            </li>
          ))}
        </Stagger>
      </Specimen>
      <Specimen
        title="Pressable"
        description="Everything you press gives a little. Press and hold."
        motion="100ms ease-soft · scale 0.97, icon buttons 0.95 · hover colour 150ms ease-soft"
      >
        <State label="Default">
          <button type="button" className="button pressable">
            Send a test
          </button>
        </State>
        <State label="Pressed" force="active">
          <button type="button" className="button pressable">
            Send a test
          </button>
        </State>
        <State label="Icon button">
          <button
            type="button"
            className={`icon-button raised pressable ${styles.iconButton}`}
            aria-label="Add"
          >
            <Plus size={18} aria-hidden="true" />
          </button>
        </State>
        <State label="Disabled: no press">
          <button type="button" className="button pressable" disabled>
            Send a test
          </button>
        </State>
      </Specimen>
      <Specimen title="Rules" description="What every animation in Flare keeps to." layout="block">
        <ol className={styles.rules}>
          {rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ol>
      </Specimen>
    </>
  );
}

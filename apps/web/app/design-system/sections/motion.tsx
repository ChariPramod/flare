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
  useMotionFeatures,
  useSprings,
  type SpringName,
} from '../../../components/ds/motion';
import { developerGroups, menuGroups } from '../../../components/navigation';
import { Specimen, State } from '../specimen';
import styles from './motion.module.css';

const durationUses = {
  1: 'Hover colour, row highlight',
  2: 'Press, checkbox, switch, focus ring',
  3: 'Tooltip, popover, menu, select',
  4: 'Dialog, tabs, accordion, banner',
  5: 'Drawer, toast, side panel',
  6: 'Chart entrance, number count',
};
const curves = [
  ['ease-out', [0.23, 1, 0.32, 1], 'Entering, leaving, and the default'],
  ['ease-in-out', [0.77, 0, 0.175, 1], 'Moving while staying on screen'],
  ['ease-drawer', [0.32, 0.72, 0, 1], 'Drawer, sheet, side panel'],
  ['ease-hover', [0.25, 0.1, 0.25, 1], 'Colour on hover'],
] as const;
const springUses: [SpringName, string, string][] = [
  ['snap', '300ms · bounce 0', 'Layout changes'],
  ['slide', '400ms · bounce 0.15', 'The highlight between tabs'],
  ['soft', '500ms · bounce 0.2', 'Letting go'],
  ['pull', '150 / 15 / 0.1', 'Following the pointer'],
];
const rules = [
  'Ask first whether it should move at all. Things done with the keyboard, or a hundred times a day, do not animate. Hover changes colour only, in 100ms.',
  'Entering and leaving use ease-out, never ease-in. Leaving is faster than entering, about 70 % of the time.',
  'Nothing grows from nothing: start at scale 0.96 and opacity 0. Menus and tooltips grow from their trigger. Dialogs stay centred.',
  'Everything you can press scales to 0.97 while pressed, 160ms ease-out. Rows and cards that navigate do not scale.',
  'Animate only transform, opacity, filter and clip-path. Measured height for accordions is the one exception.',
  'Use transitions for anything that can be reversed half way. Use keyframes only for things that run once.',
  'Groups enter 30 to 60ms apart, at most 8 items, and never block a click.',
  'Numbers use tabular figures so they do not jitter. A number counts up once, on first appearance.',
  'A theme change has no transition at all.',
  'With reduced motion, keep opacity and colour, and drop movement, scale and blur. Counters and charts show their final state at once.',
  'Hover motion only runs with a mouse or a trackpad.',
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
          {name === chosen && (
            <SlidingHighlight
              group={group}
              spring={kind === 'rows' ? 'snap' : 'slide'}
              className={styles.highlight}
            />
          )}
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

function ContactCount() {
  const [count, setCount] = useState(412);
  return (
    <div className={styles.stepper}>
      <button
        type="button"
        className={`icon-button raised compact pressable ${styles.iconButton}`}
        aria-label="Remove a contact"
        onClick={() => setCount(count - 1)}
      >
        <Minus size={16} aria-hidden="true" />
      </button>
      <AnimatedNumber value={count} motion="change" className={styles.count} />
      <button
        type="button"
        className={`icon-button raised compact pressable ${styles.iconButton}`}
        aria-label="Add a contact"
        onClick={() => setCount(count + 1)}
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
        description="Six lengths. All six dots start together, so the bars read as a clock."
        layout="block"
        replay
      >
        <ul className={styles.durations}>
          {(Object.keys(durationUses) as unknown as (keyof typeof durationUses)[]).map((step) => (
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
              <span className={styles.use}>{use}</span>
            </li>
          ))}
        </ul>
      </Specimen>
      <Specimen
        title="Springs"
        description="For things that can be caught half way. The graph shows the first 700ms."
        motion="motion library · duration and bounce, or stiffness, damping and mass"
        layout="block"
        replay
      >
        <ul className={styles.curves}>
          {springUses.map(([name, value, use]) => (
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
              <strong>{name}</strong>
              <code>{value}</code>
              <span className={styles.use}>{use}</span>
            </li>
          ))}
        </ul>
      </Specimen>
      <Specimen
        title="Sliding highlight"
        description="One highlight moves to the item you click. Click a second item before the first move ends."
        motion="slide 400ms, bounce 0.15 · rows use snap 300ms · instant from the keyboard"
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
        description="A number counts up once, when it first appears. The width is reserved, so nothing around it moves."
        motion="700ms ease-out · final value at once with reduced motion"
        replay
      >
        <State label="Contacts">
          <AnimatedNumber value={8240} className={styles.stat} />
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
        description="For small counts that go up and down. Press plus or minus."
        motion="200ms ease-out · old slides up and out, new slides in"
      >
        <State label="Beta testers">
          <ContactCount />
        </State>
      </Specimen>
      <Specimen
        title="Icon swap"
        description="Two icons trade places in the same spot. Press each button."
        motion="160ms ease-out · scale 0.8 to 1 · blur 2px"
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
        motion="pull 150 / 15 / 0.1, at most 6px, label 3px more · returns with soft 500ms"
      >
        <State label="Within 1.5 times its size">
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
        <Stagger as="ul" gap={30} className={styles.list}>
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
        motion="160ms ease-out · scale 0.97, icon buttons 0.94"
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

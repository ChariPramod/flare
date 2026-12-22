'use client';

import { Copy, Ellipsis, Plus, Search, Check, type LucideIcon } from 'lucide-react';
import type { CSSProperties } from 'react';
import { developerGroups, menuGroups } from '../../../components/navigation';
import { Specimen, State } from '../specimen';
import styles from './foundations.module.css';

const themes = ['light', 'dark'] as const;
const surfaces = ['canvas', 'panel', 'surface', 'well'];
const signals = ['sage', 'amber', 'red', 'blue'];
const colours = [
  {
    name: 'Surfaces',
    description: 'What things sit on. Scrim dims the page behind a dialog or a drawer.',
    tokens: ['canvas', 'panel', 'surface', 'well', 'subtle', 'selected', 'scrim'],
  },
  {
    name: 'Text and lines',
    description: 'Faint is for placeholders and disabled text only: it is too light to read.',
    tokens: ['ink', 'ink-soft', 'muted', 'faint', 'line', 'line-strong'],
  },
  {
    name: 'Action and inverse',
    description:
      'Primary means something to press. Inverse is the same pair for tooltips and data. Red-strong is for the danger button only.',
    tokens: ['primary', 'on-primary', 'inverse', 'on-inverse', 'red-strong', 'on-red'],
  },
  {
    name: 'Signals',
    description:
      'One solid per signal. The soft fill and the line are that solid, thinned out, so they sit on any surface.',
    tokens: signals.flatMap((name) => [name, `${name}-soft`, `${name}-line`, `${name}-ink`]),
  },
];
const textTokens = new Set([
  'ink',
  'ink-soft',
  'muted',
  'faint',
  'on-primary',
  'on-inverse',
  'on-red',
  ...signals.map((name) => `${name}-ink`),
]);
const backing: Record<string, string> = {
  'on-primary': 'primary',
  'on-inverse': 'inverse',
  'on-red': 'red-strong',
  ...Object.fromEntries(signals.map((name) => [`${name}-ink`, `${name}-soft`])),
};

const typeStyles = [
  ['display', '32 / 38', '500', '32px', 'Your campaign is on its way'],
  ['stat', '28 / 32', '500', '28px', '8,240'],
  ['title', '24 / 30', '600', '24px', 'Good morning, Maya'],
  ['heading', '18 / 24', '600', '18px', 'Recent campaigns'],
  ['subheading', '15 / 20', '600', '15px', 'Newsletter'],
  ['nav', '14 / 20', '500', '14px', 'Campaigns'],
  ['body', '14 / 20', '400', '14px', 'Sent to 8,240 contacts on Monday at 09:30.'],
  ['body-strong', '14 / 20', '500', '14px', 'Create campaign'],
  ['small', '13 / 18', '400', '13px', 'Contacts who opened at least one email.'],
  ['label', '12 / 16', '500', '12px', 'Sending'],
  ['mono', '13 / 18', '400', '13px', '1,204 / 5,000'],
  ['2xs', '11 / 15', '500', '11px', '⌘K   20K   75%', 'mono only'],
];
const spacing = [
  ['0-5', 2],
  ['1', 4],
  ['1-5', 6],
  ['2', 8],
  ['3', 12],
  ['4', 16],
  ['5', 20],
  ['6', 24],
  ['8', 32],
  ['10', 40],
  ['12', 48],
  ['16', 64],
] as const;
const radii = [
  ['xs', 6],
  ['sm', 8],
  ['md', 10],
  ['ml', 12],
  ['lg', 14],
  ['xl', 20],
  ['2xl', 24],
  ['full', 999],
] as const;
const shadows = [
  ['ring', 'Fields and flat panels'],
  ['raised', 'Cards and buttons'],
  ['raised-hover', 'Cards that are links, on hover'],
  ['well', 'Anything inset'],
  ['floating', 'Menus and popovers'],
  ['overlay', 'Dialogs and the palette'],
  ['primary', 'Primary button'],
  ['focus', 'Keyboard focus'],
] as const;
const icons = [
  ...new Map<string, LucideIcon>([
    ...[...menuGroups('campaigns'), ...menuGroups('developer')].flatMap(({ items }) =>
      items.map(([, label, Icon]): [string, LucideIcon] => [label, Icon]),
    ),
    ...developerGroups().map(({ label, Icon }): [string, LucideIcon] => [label, Icon]),
    ['Search', Search],
    ['Add', Plus],
    ['Copy', Copy],
    ['Done', Check],
    ['More', Ellipsis],
  ]),
];

function Value({ token }: { token: string }) {
  return (
    <code
      ref={(element) => {
        if (!element) return;
        const value = getComputedStyle(element).getPropertyValue(`--color-${token}`).trim();
        element.textContent = value
          .replace(/^color-mix\(.+ (\d+)%, transparent\)$/, '$1 % solid')
          .replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3')
          .replace(/^#.+/, (hex) => hex.toUpperCase());
      }}
    />
  );
}

function Swatch({ token }: { token: string }) {
  return (
    <li className={styles.swatch}>
      <div className={styles.halves}>
        {themes.map((theme) => (
          <div key={theme} data-theme={theme}>
            {textTokens.has(token) ? (
              <span
                className={styles.fill}
                style={{
                  background: `var(--color-${backing[token] ?? 'panel'})`,
                  color: `var(--color-${token})`,
                }}
              >
                Ag
              </span>
            ) : (
              <span className={styles.fill} style={{ background: `var(--color-${token})` }} />
            )}
            <Value token={token} />
          </div>
        ))}
      </div>
      <strong>{token}</strong>
    </li>
  );
}

function Layers({ depth = 0 }: { depth?: number }) {
  const name = surfaces[depth];
  if (!name) return null;
  return (
    <div className={styles.layer} data-surface={name}>
      <p>
        <strong>{name}</strong>
        <Value token={name} />
      </p>
      <Layers depth={depth + 1} />
      {name === 'surface' && (
        <div className={styles.rows}>
          <span>Row</span>
          <span data-row="subtle">Row, hover: subtle</span>
          <span data-row="selected">Row, chosen: selected</span>
        </div>
      )}
    </div>
  );
}

export default function Foundations() {
  return (
    <>
      <Specimen
        title="Layers"
        description="A page is these four surfaces, one on top of the other. A well is always darker than what it sits in."
        layout="block"
      >
        <div className={styles.themes}>
          {themes.map((theme) => (
            <div key={theme} data-theme={theme}>
              <Layers />
            </div>
          ))}
        </div>
      </Specimen>
      {colours.map(({ name, description, tokens }) => (
        <Specimen
          key={name}
          title={name}
          description={`${description} Light on the left, dark on the right.`}
          layout="block"
        >
          <ul className={styles.swatches}>
            {tokens.map((token) => (
              <Swatch key={token} token={token} />
            ))}
          </ul>
        </Specimen>
      ))}
      <Specimen
        title="Type"
        description="Geist for words, Geist Mono for labels, counts, times and ids. 2xs is for key caps and axis ticks, never a sentence."
        layout="block"
      >
        <ul className={styles.types}>
          {typeStyles.map(([name, size, weight, pixels, sample, note]) => (
            <li key={name}>
              <strong>
                {name}
                <span>
                  {size} · {weight}
                  {note && ` · ${note}`}
                </span>
              </strong>
              <p
                data-type={name}
                style={{
                  fontSize: pixels,
                  fontWeight: weight,
                  lineHeight: `var(--leading-${name})`,
                  letterSpacing: `var(--tracking-${name})`,
                }}
              >
                {sample}
              </p>
            </li>
          ))}
        </ul>
      </Specimen>
      <Specimen title="Spacing" description="Twelve steps. Nothing in between." layout="block">
        <ul className={styles.spacing}>
          {spacing.map(([name, size]) => (
            <li key={name}>
              <span style={{ width: `var(--spacing-${name})`, height: `var(--spacing-${name})` }} />
              <strong>{size}</strong>
              <code>{name}</code>
            </li>
          ))}
        </ul>
      </Specimen>
      <Specimen
        title="Corners"
        description="Small things get small corners, panels get large ones."
      >
        {radii.map(([name, size]) => (
          <State key={name} label={size === 999 ? name : `${name} · ${size}`}>
            <span className={styles.corner} style={{ borderRadius: `var(--radius-${name})` }} />
          </State>
        ))}
      </Specimen>
      <Specimen
        title="Nested corners"
        description="Outer radius = inner radius + the space between them, so both curves share one centre."
      >
        <State label="Right: 20 outside, 12 between, 8 inside">
          <span className={styles.nest}>
            <span />
          </span>
        </State>
        <State label="Wrong: 20 twice, the corner looks pinched">
          <span className={styles.nest} data-wrong="">
            <span />
          </span>
        </State>
      </Specimen>
      <Specimen
        title="Shadows"
        description="An edge first, then a little depth. In the light the small shadows are a warm near-black; in the dark the top edge catches the light."
        layout="block"
      >
        <div className={styles.themes}>
          {themes.map((theme) => (
            <ul key={theme} data-theme={theme} className={styles.shadows}>
              {shadows.map(([name, use]) => (
                <li
                  key={name}
                  data-shadow={name}
                  style={{ '--card-shadow': `var(--shadow-${name})` } as CSSProperties}
                >
                  <strong>{name}</strong>
                  <span>{use}</span>
                </li>
              ))}
            </ul>
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Icons"
        description="Lucide, line weight 1.6. 16 in tables and rows, 18 in buttons, 20 in headers."
        layout="block"
      >
        <ul className={styles.icons}>
          {icons.map(([label, Icon]) => (
            <li key={label}>
              <span>
                {[16, 18, 20].map((size) => (
                  <Icon key={size} size={size} aria-hidden="true" />
                ))}
              </span>
              {label}
            </li>
          ))}
        </ul>
      </Specimen>
    </>
  );
}

'use client';

import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Archive,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  FlaskConical,
  Send,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, IconButton } from '../../../components/ds/button';
import { ButtonGroup, ButtonGroupText } from '../../../components/ds/button-group';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../../../components/ds/menu';
import { TextLink } from '../../../components/ds/text-link';
import { prepareForcedStates } from '../force-states';
import { Specimen, State } from '../specimen';
import { Themes, pause } from './patterns-parts';
import styles from './patterns.module.css';

const here = '/design-system/patterns';
const aligned = [
  { name: 'Left', Icon: AlignLeft },
  { name: 'Centre', Icon: AlignCenter },
  { name: 'Right', Icon: AlignRight },
];

function Align() {
  const [chosen, setChosen] = useState('Left');
  return (
    <ButtonGroup label="Align the text" shape="square">
      {aligned.map(({ name, Icon }) => (
        <IconButton
          key={name}
          label={name}
          aria-pressed={chosen === name}
          onClick={() => setChosen(name)}
        >
          <Icon aria-hidden="true" />
        </IconButton>
      ))}
    </ButtonGroup>
  );
}

function Pager() {
  const [page, setPage] = useState(0);
  return (
    <ButtonGroup label="Pages" shape="square">
      <IconButton label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}>
        <ChevronLeft aria-hidden="true" />
      </IconButton>
      <ButtonGroupText>
        {page * 25 + 1}–{Math.min(page * 25 + 25, 240)} of 240
      </ButtonGroupText>
      <IconButton label="Next page" disabled={page === 9} onClick={() => setPage(page + 1)}>
        <ChevronRight aria-hidden="true" />
      </IconButton>
    </ButtonGroup>
  );
}

function WithMenu({ size }: { size?: 'sm' | 'md' }) {
  const [loading, setLoading] = useState(false);
  return (
    <ButtonGroup label="Campaign">
      <Button
        size={size}
        leading={<Send />}
        loading={loading}
        onClick={async () => {
          setLoading(true);
          await pause(1200);
          setLoading(false);
        }}
      >
        Send test
      </Button>
      <Button size={size} leading={<Eye />}>
        Preview
      </Button>
      <Menu>
        <MenuTrigger asChild>
          <Button size={size} trailing={<ChevronDown />}>
            More
          </Button>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem icon={<Copy />}>Duplicate</MenuItem>
          <MenuItem icon={<FlaskConical />}>Start an A/B test</MenuItem>
          <MenuItem icon={<Archive />}>Archive</MenuItem>
        </MenuContent>
      </Menu>
    </ButtonGroup>
  );
}

function Three({ off = false }: { off?: boolean }) {
  return (
    <ButtonGroup label="Campaign">
      <Button>Preview</Button>
      <Button disabled={off}>Duplicate</Button>
      <Button>Archive</Button>
    </ButtonGroup>
  );
}

function ForcedThree({ force }: { force: string }) {
  useEffect(prepareForcedStates, []);
  return (
    <ButtonGroup label="Campaign">
      <Button>Preview</Button>
      <Button data-force={force}>Duplicate</Button>
      <Button>Archive</Button>
    </ButtonGroup>
  );
}

const links = (
  <>
    <TextLink href={here}>Read the guide</TextLink>
    <TextLink href={here} arrow>
      See all emails
    </TextLink>
    <TextLink href="https://example.com" external>
      Open DNS
    </TextLink>
    <TextLink href={here} variant="quiet">
      Skip for now
    </TextLink>
  </>
);

export function LinkSpecimens() {
  return (
    <>
      <Specimen
        title="Button group"
        description="A few actions on the same thing, in one shape with hairlines between. One of them may open a menu."
        motion="fill 150ms ease-soft · press: the label goes to 0.97 in 100ms, the shape stays whole"
      >
        <State label="With a menu">
          <WithMenu />
        </State>
        <State label="Small">
          <WithMenu size="sm" />
        </State>
        <State label="One is on">
          <Align />
        </State>
        <State label="Pager">
          <Pager />
        </State>
        <State label="Rest">
          <Three />
        </State>
        <State label="Hover on the second">
          <ForcedThree force="hover" />
        </State>
        <State label="The second pressed">
          <ForcedThree force="active" />
        </State>
        <State label="Focus on the second">
          <ForcedThree force="focus-visible" />
        </State>
        <State label="Disabled">
          <Three off />
        </State>
      </Specimen>
      <Specimen
        title="Text link"
        description="Blue and underlined inside a sentence. On its own it is ink with an arrow; a link that leaves Flare points up and out."
        motion="colour and underline 150ms ease-soft · the arrow stays still"
        layout="block"
      >
        <Themes>
          {() => (
            <div className={styles.linkTable}>
              {(['rest', 'hover', 'focus-visible'] as const).map((state) => (
                <div key={state} data-force={state} className={styles.linkColumn}>
                  <p className={styles.exampleLabel}>{state.replace('-visible', '')}</p>
                  {links}
                </div>
              ))}
              <p className={styles.sentence}>
                Add these records at your DNS provider.{' '}
                <TextLink href={here}>Read the guide for the most used providers</TextLink>, or{' '}
                <TextLink onClick={() => undefined}>send them to a colleague</TextLink>. When both
                are found,{' '}
                <TextLink href="https://example.com" external variant="inline">
                  news.northwind.example
                </TextLink>{' '}
                can send.
              </p>
            </div>
          )}
        </Themes>
      </Specimen>
    </>
  );
}

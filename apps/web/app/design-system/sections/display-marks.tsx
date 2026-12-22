'use client';

import { ArrowDown, ArrowUp, Check, Clock, FlaskConical, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Avatar, AvatarStack } from '../../../components/ds/avatar';
import { Badge, StatusPill, type Tone } from '../../../components/ds/badge';
import { Button } from '../../../components/ds/button';
import { Count } from '../../../components/ds/count';
import { Kbd } from '../../../components/ds/kbd';
import { StatusDot } from '../../../components/ds/status-dot';
import { Specimen, State } from '../specimen';
import { Themes } from './display-themes';
import styles from './display.module.css';

const tones: [Tone, string][] = [
  ['neutral', 'Draft'],
  ['sage', 'Verified'],
  ['amber', 'Pending'],
  ['red', 'Failed'],
  ['blue', 'Scheduled'],
];
export const people = [
  { name: 'Maya Okafor' },
  { name: 'Leo Brandt' },
  { name: 'Ines Duarte' },
  { name: 'Tom Whitaker' },
  { name: 'Ada Lindqvist' },
  { name: 'Noor Haddad' },
];

function Counts() {
  const [value, setValue] = useState(1204);
  const [unread, setUnread] = useState(3);
  return (
    <div className={styles.stack}>
      <div className={`${styles.row} ${styles.wide}`}>
        <State label="Plain">
          <Count value={value} />
        </State>
        <State label="Soft">
          <Count value={unread} variant="soft" label="scheduled" />
        </State>
        <State label="Attention">
          <Count value={unread} variant="attention" label="unread" />
        </State>
        <State label="Attention, long">
          <Count value={value} variant="attention" label="unread" />
        </State>
      </div>
      <div className={styles.controls}>
        <Button
          size="sm"
          onClick={() => {
            setValue(value + 1);
            setUnread(unread + 1);
          }}
        >
          Add one
        </Button>
        <Button
          size="sm"
          disabled={unread === 0}
          onClick={() => {
            setValue(value - 1);
            setUnread(unread - 1);
          }}
        >
          Take one away
        </Button>
      </div>
    </div>
  );
}

export function DisplayMarks() {
  return (
    <>
      <Specimen
        title="Badge"
        description="A short word about the thing next to it. Colour always comes with a word."
        layout="block"
      >
        <Themes>
          {(['soft', 'solid', 'outline'] as const).map((variant) => (
            <div key={variant} className={styles.row}>
              {tones.map(([tone, word]) => (
                <Badge key={tone} tone={tone} variant={variant}>
                  {word}
                </Badge>
              ))}
            </div>
          ))}
          <div className={styles.row}>
            {tones.map(([tone, word]) => (
              <Badge key={tone} tone={tone} dot>
                {word}
              </Badge>
            ))}
          </div>
          <div className={styles.row}>
            <Badge icon={<FlaskConical />}>A/B test</Badge>
            <Badge tone="sage" icon={<Check />}>
              Sent
            </Badge>
            <Badge tone="amber" icon={<Clock />}>
              Waiting
            </Badge>
            <Badge tone="red" icon={<TriangleAlert />}>
              3 bounced
            </Badge>
          </div>
          <div className={styles.row}>
            <Badge tone="sage" icon={<ArrowUp />}>
              4.1%
            </Badge>
            <Badge tone="red" icon={<ArrowDown />}>
              0.8%
            </Badge>
            <Badge>0.0%</Badge>
          </div>
        </Themes>
      </Specimen>
      <Specimen
        title="Status pill"
        description="The state of something that runs. The live one pulses."
        motion="live dot: scale 1 to 1.8 and fade, 1.6s ease-soft, loops · still with reduced motion"
        layout="block"
      >
        <Themes>
          <div className={styles.row}>
            {tones.map(([tone, word]) => (
              <StatusPill key={tone} tone={tone}>
                {word}
              </StatusPill>
            ))}
          </div>
          <div className={styles.row}>
            <StatusPill tone="sage" live>
              Live
            </StatusPill>
            <StatusPill tone="amber" live>
              Sending
            </StatusPill>
            <StatusPill tone="red" live>
              Down
            </StatusPill>
          </div>
        </Themes>
      </Specimen>
      <Specimen
        title="Shortcut key"
        description="Boxed on a page. Plain inside a button, a menu or a tooltip."
        layout="block"
      >
        <Themes>
          <div className={`${styles.row} ${styles.wide}`}>
            <Kbd>C</Kbd>
            <Kbd>esc</Kbd>
            <Kbd keys={['⌘', 'K']} />
            <Kbd keys={['⌘', '⇧', 'N']} />
            <Kbd variant="plain">⌘K</Kbd>
            <Kbd variant="plain" keys={['⌘', 'K']} />
          </div>
          <div className={styles.row}>
            <Button variant="primary" shortcut="C">
              New campaign
            </Button>
            <Button variant="outline" shortcut="⌘K">
              Search
            </Button>
          </div>
        </Themes>
      </Specimen>
      <Specimen
        title="Count"
        description="How many. Attention is for things waiting for you."
        motion="on a new value: only the digits that changed move"
      >
        <Counts />
      </Specimen>
      <Specimen title="Status dot" description="Always beside a word, or with a name of its own.">
        <State label="Healthy">
          <StatusDot tone="sage" label="Healthy" />
        </State>
        <State label="Attention">
          <StatusDot tone="amber" label="Attention" />
        </State>
        <State label="Failed">
          <StatusDot tone="red" label="Failed" />
        </State>
        <State label="Information">
          <StatusDot tone="blue" label="Information" />
        </State>
        <State label="Off">
          <StatusDot label="Off" />
        </State>
      </Specimen>
      <Specimen
        title="Avatar"
        description="Initials in a colour picked from the name, so a person keeps theirs."
        layout="block"
      >
        <Themes>
          <div className={`${styles.row} ${styles.wide}`}>
            <Avatar name="Maya Okafor" size="sm" />
            <Avatar name="Maya Okafor" />
            <Avatar name="Maya Okafor" size="lg" />
            <Avatar name="Leo Brandt" size="sm" status="sage" statusLabel="active" />
            <Avatar name="Leo Brandt" status="sage" statusLabel="active" />
            <Avatar name="Leo Brandt" size="lg" status="amber" statusLabel="away" />
          </div>
          <div className={styles.row}>
            {people.slice(0, 5).map(({ name }, index) => (
              <Avatar key={name} name={name} tone={tones[index]![0]} />
            ))}
          </div>
          <div className={`${styles.row} ${styles.wide}`}>
            <AvatarStack people={people} size="sm" />
            <AvatarStack people={people} />
            <AvatarStack people={people.slice(0, 3)} size="lg" />
          </div>
          <div className={styles.person}>
            <Avatar name="Maya Okafor" decorative />
            <div>
              <strong>Maya Okafor</strong>
              <small>Owner · Northwind Studio</small>
            </div>
          </div>
        </Themes>
      </Specimen>
    </>
  );
}

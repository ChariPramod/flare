'use client';

import { ArrowUpRight, Ellipsis, Mail } from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import { AnnouncementCard } from '../../../components/ds/announcement-card';
import { AvatarStack } from '../../../components/ds/avatar';
import { Badge, StatusPill } from '../../../components/ds/badge';
import { Button, IconButton } from '../../../components/ds/button';
import {
  Card,
  CardFooter,
  CardHeader,
  Tray,
  TrayCards,
  TrayFooter,
  TrayHeader,
} from '../../../components/ds/card';
import { ProgressRing, RingProgressCard } from '../../../components/ds/progress-ring';
import { SegmentedProgress } from '../../../components/ds/segmented-progress';
import { Specimen, State } from '../specimen';
import { people } from './display-marks';
import { Themes } from './display-themes';
import styles from './display.module.css';

const times = [
  { time: 'Thu 14:30', rate: '45.2%', best: true },
  { time: 'Mon 09:00', rate: '41.8%', best: false },
];

export function TimeChoice() {
  const [chosen, setChosen] = useState('Thu 14:30');
  return (
    <TrayCards
      role="group"
      aria-label="Send time"
      style={{ '--tray-min': '150px' } as CSSProperties}
    >
      {times.map(({ time, rate, best }) => (
        <Card
          key={time}
          selected={chosen === time}
          onClick={() => setChosen(time)}
          className={styles.choice}
        >
          <span className={styles.line}>
            <Mail size={16} strokeWidth={1.6} aria-hidden="true" />
            {best && (
              <Badge tone="sage" variant="solid">
                Best
              </Badge>
            )}
          </span>
          <span>
            <small>{time}</small>
            <strong>{rate}</strong>
            <small>expected open rate</small>
          </span>
        </Card>
      ))}
    </TrayCards>
  );
}

function Announcements() {
  const [open, setOpen] = useState({ full: true, amber: true, compact: true });
  const all = open.full && open.amber && open.compact;
  return (
    <div className={styles.stack}>
      <div className={styles.cards}>
        {open.full && (
          <AnnouncementCard
            chip="Setup · 3 of 4"
            action="Verify domain"
            onDismiss={() => setOpen((now) => ({ ...now, full: false }))}
          >
            Verify your domain to send from your own address.
          </AnnouncementCard>
        )}
        {open.amber && (
          <AnnouncementCard
            chip="New"
            glow="amber"
            action="Send test"
            onDismiss={() => setOpen((now) => ({ ...now, amber: false }))}
          >
            Send a test email and see it land in your test inbox.
          </AnnouncementCard>
        )}
        {open.compact && (
          <AnnouncementCard
            compact
            chip="Setup · 3 of 4"
            action="Verify domain"
            onDismiss={() => setOpen((now) => ({ ...now, compact: false }))}
          >
            Verify your domain to send from your own address.
          </AnnouncementCard>
        )}
      </div>
      {!all && (
        <div className={styles.controls}>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setOpen({ full: true, amber: true, compact: true })}
          >
            Bring them back
          </Button>
        </div>
      )}
    </div>
  );
}

function Steps() {
  const [done, setDone] = useState(2);
  const total = 4;
  return (
    <div className={styles.stack}>
      <div className={styles.panel}>
        <SegmentedProgress label="Verify your domain" done={done} total={total} />
      </div>
      <div className={styles.controls}>
        <Button size="sm" disabled={done === 0} onClick={() => setDone(done - 1)}>
          Back
        </Button>
        <Button size="sm" disabled={done === total} onClick={() => setDone(done + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
}

export function DisplayCards() {
  return (
    <>
      <Specimen
        title="Card"
        description="The surface everything sits on. A card that is a link deepens its shadow, and stays where it is."
        motion="link card hover: shadow in 150ms ease-soft · no lift, no scale"
        layout="block"
      >
        <Themes>
          <Card>
            <CardHeader
              title="October product update"
              description="Sent to Newsletter"
              action={
                <IconButton label="More" size="xs">
                  <Ellipsis size={16} aria-hidden="true" />
                </IconButton>
              }
            />
            <div className={styles.line}>
              <StatusPill tone="sage">Sent</StatusPill>
              <AvatarStack people={people.slice(0, 3)} size="sm" />
            </div>
            <CardFooter>
              <span>8,198 delivered</span>
              <Button size="xs" variant="outline">
                Results
              </Button>
            </CardFooter>
          </Card>
          <Card href="#card">
            <CardHeader
              title="Autumn sale, last call"
              description="A link card. Hover it."
              action={<ArrowUpRight size={16} strokeWidth={1.6} aria-hidden="true" />}
            />
            <Badge>A/B test</Badge>
          </Card>
        </Themes>
        <div className={styles.row} style={{ marginTop: 'var(--spacing-5)' }}>
          {([undefined, 'hover', 'focus-visible'] as const).map((force) => (
            <State key={force ?? 'rest'} label={force ?? 'rest'} force={force}>
              <Card href="#card" className={styles.panel}>
                <CardHeader title="Newsletter" description="8,240 contacts" />
              </Card>
            </State>
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Inverted card"
        description="The one you chose. Press the other to move the choice."
        motion="on click: the fill fades in 150ms ease-soft"
        layout="block"
      >
        <Themes>
          <TimeChoice />
        </Themes>
      </Specimen>
      <Specimen
        title="Tray"
        description="Holds cards that belong together. Titles sit on the tray, data on the cards."
        layout="block"
      >
        <Themes>
          <Tray>
            <TrayHeader
              title="Lists"
              description="Who you can write to"
              action={
                <Button size="xs" variant="outline">
                  New list
                </Button>
              }
            />
            <TrayCards style={{ '--tray-min': '130px' } as CSSProperties}>
              <Card>
                <small className={styles.note}>Newsletter</small>
                <div className={styles.big} style={{ marginTop: 0 }}>
                  8,240
                </div>
              </Card>
              <Card>
                <small className={styles.note}>Customers</small>
                <div className={styles.big} style={{ marginTop: 0 }}>
                  3,120
                </div>
              </Card>
            </TrayCards>
            <TrayFooter>
              <span>11,772 contacts in all</span>
              <span>3 lists</span>
            </TrayFooter>
          </Tray>
        </Themes>
      </Specimen>
      <Specimen
        title="Announcement card"
        description="One thing worth doing next. Close it, or press Later."
        motion="dismiss: height 260ms ease-panel, opacity 260ms ease-soft"
        replay
        layout="block"
      >
        <Announcements />
        <div style={{ marginTop: 'var(--spacing-6)' }}>
          <Themes>
            <AnnouncementCard chip="Setup · 3 of 4" action="Verify domain" onDismiss={() => {}}>
              Verify your domain to send from your own address.
            </AnnouncementCard>
            <AnnouncementCard
              compact
              chip="Setup · 2 of 4"
              action="Import contacts"
              onDismiss={() => {}}
            >
              Import your contacts to plan your first campaign.
            </AnnouncementCard>
          </Themes>
        </div>
      </Specimen>
      <Specimen
        title="Progress ring"
        description="How far along, in the smallest space."
        motion="first view: sweeps from 0 in 700ms ease-out, the number counts with it"
        replay
        layout="block"
      >
        <Themes>
          <div className={`${styles.row} ${styles.wide}`}>
            <ProgressRing value={25} label="Setup" tone="ink" />
            <ProgressRing value={50} label="Setup" tone="amber" />
            <ProgressRing value={75} label="Setup" />
            <ProgressRing value={97} label="Daily limit" tone="red" />
            <ProgressRing value={100} label="Setup" />
            <ProgressRing value={0} label="Setup" />
          </div>
          <div className={`${styles.row} ${styles.wide}`}>
            <ProgressRing size="sm" value={30} label="Import" tone="ink" />
            <ProgressRing size="sm" value={60} label="Import" tone="amber" />
            <ProgressRing size="sm" value={80} label="Import" />
          </div>
          <div className={`${styles.row} ${styles.wide}`}>
            <ProgressRing size="xl" value={64} label="Daily limit" caption="of 5,000" />
            <ProgressRing size="lg" value={75} label="Setup" />
            <ProgressRing size="lg" value={100} label="Setup" />
          </div>
          <RingProgressCard
            href="#progress-ring"
            value={75}
            title="Finish setting up"
            detail="3 of 4 done"
          />
        </Themes>
      </Specimen>
      <Specimen
        title="Segmented progress"
        description="A few known steps. Green is done, the dark one is where you are."
        motion="next step: the segment fills from the left in 260ms ease-panel"
      >
        <Steps />
      </Specimen>
    </>
  );
}

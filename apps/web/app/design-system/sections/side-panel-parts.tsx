'use client';

import { Bell, Gauge, Globe, Mail, Plus, Send, Settings, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { AnnouncementCard } from '../../../components/ds/announcement-card';
import { Button, IconButton } from '../../../components/ds/button';
import { EnvironmentChip } from '../../../components/ds/environment-chip';
import {
  NavChild,
  NavChildren,
  NavLabel,
  NavRow,
  type NavCount,
} from '../../../components/ds/nav-row';
import { PersonCard, type Quota } from '../../../components/ds/person-card';
import { ProgressRing } from '../../../components/ds/progress-ring';
import { RailTile } from '../../../components/ds/rail-tile';
import { SearchField } from '../../../components/ds/search-field';
import type { WorkspaceView } from '../../../components/navigation';
import { setupSteps } from '../../../components/side-panel/setup';
import { ViewSwitch } from '../../../components/side-panel/view-switch';
import { Specimen, State } from '../specimen';
import styles from './side-panel.module.css';

const none = () => undefined;
const plus = <Plus size={16} strokeWidth={1.8} aria-hidden="true" />;
const forced = ['hover', 'active', 'focus-visible'] as const;
const stateNames = { hover: 'Hover', active: 'Pressed', 'focus-visible': 'Focus' };

const rowCounts: [string, NavCount][] = [
  ['With a count', { value: 11772, label: '11,772 contacts' }],
  ['Waiting for its time', { value: 2, label: '2 scheduled', variant: 'soft' }],
  ['Needs attention', { value: 3, label: '3 new test emails', variant: 'attention' }],
  ['With a status dot', { value: 2, label: '2 domains', dot: 'amber' }],
];

export function NavRows() {
  const [shown, setShown] = useState('Security');
  const row = { href: '/design-system/side-panel', icon: Send, label: 'Campaigns' };
  return (
    <Specimen
      title="Nav row"
      description="One page of the menu. Point at a row and its icon moves once."
      motion="Fill 100ms · selected row slides with slide, on a click only · icon 600ms, once"
    >
      <State label="Rest">
        <div className={styles.row}>
          <NavRow {...row} highlight="part-rest" />
        </div>
      </State>
      {forced.map((force) => (
        <State key={force} label={stateNames[force]} force={force}>
          <div className={styles.row}>
            <NavRow {...row} highlight={`part-${force}`} />
          </div>
        </State>
      ))}
      <State label="Selected">
        <div className={styles.row}>
          <NavRow {...row} current highlight="part-current" />
        </div>
      </State>
      {rowCounts.map(([label, count]) => (
        <State key={label} label={label}>
          <div className={styles.row}>
            <NavRow {...row} icon={Globe} label="Page" count={count} highlight={`part-${label}`} />
          </div>
        </State>
      ))}
      <State label="Collapsed, with a status dot">
        <div className={styles.small}>
          <NavRow
            {...row}
            icon={Globe}
            label="Domains"
            collapsed
            count={rowCounts[3]![1]}
            highlight="part-small"
          />
        </div>
      </State>
      <State label="With child rows">
        <div className={styles.row}>
          <NavRow {...row} icon={Settings} label="Settings" current highlight="part-parent" />
          <NavChildren label="Settings sections">
            {['Profile', 'Security', 'Sending', 'Audit log'].map((name) => (
              <NavChild
                key={name}
                href="#nav-row"
                current={name === shown}
                onClick={(event) => {
                  event.preventDefault();
                  setShown(name);
                }}
              >
                {name}
              </NavChild>
            ))}
          </NavChildren>
        </div>
      </State>
    </Specimen>
  );
}

export function GroupLabels() {
  return (
    <Specimen
      title="Group label"
      description="Names a group of rows, with a short note or an action."
    >
      <State label="Label">
        <div className={styles.row}>
          <NavLabel>Sending</NavLabel>
        </div>
      </State>
      <State label="With a note">
        <div className={styles.row}>
          <NavLabel note="30 days">By status</NavLabel>
        </div>
      </State>
      <State label="With an action">
        <div className={styles.row}>
          <NavLabel
            action={
              <IconButton label="Add a domain" size="xs">
                <Plus strokeWidth={1.6} aria-hidden="true" />
              </IconButton>
            }
          >
            Domains
          </NavLabel>
        </div>
      </State>
    </Specimen>
  );
}

export function TopParts() {
  const [view, setView] = useState<WorkspaceView>('campaigns');
  const [environment, setEnvironment] = useState('production');
  const chip = {
    options: [
      { id: 'production', name: 'Production' },
      { id: 'development', name: 'Development' },
    ],
    onValueChange: setEnvironment,
    value: environment,
    production: environment === 'production',
  };
  const action = {
    variant: 'primary',
    size: 'lg',
    block: true,
    leading: plus,
    shortcut: 'C',
  } as const;
  return (
    <>
      <Specimen
        title="View switch"
        description="Changes the whole menu: Campaigns for marketing, Developer for the API."
        motion="Fill slides with slide"
      >
        <State label={view === 'campaigns' ? 'Campaigns selected' : 'Developer selected'}>
          <div className={styles.row}>
            <ViewSwitch view={view} onSwitch={setView} />
          </div>
        </State>
      </Specimen>
      <Specimen
        title="Main action"
        description="The one thing people do most in each view. Press C anywhere outside a field."
      >
        <State label="Rest">
          <div className={`${styles.row} ${styles.action}`}>
            <Button {...action}>New campaign</Button>
          </div>
        </State>
        {forced.map((force) => (
          <State key={force} label={stateNames[force]} force={force}>
            <div className={`${styles.row} ${styles.action}`}>
              <Button {...action}>New campaign</Button>
            </div>
          </State>
        ))}
        <State label="Collapsed">
          <IconButton label="New campaign" variant="primary" size="lg">
            {plus}
          </IconButton>
        </State>
      </Specimen>
      <Specimen
        title="Search in the panel"
        description="Opens the page finder. It never types in place."
      >
        <State label="Rest">
          <div className={styles.row}>
            <SearchField label="Find a page" onOpen={none} />
          </div>
        </State>
        {(['hover', 'focus-visible'] as const).map((force) => (
          <State key={force} label={stateNames[force]} force={force}>
            <div className={styles.row}>
              <SearchField label="Find a page" onOpen={none} />
            </div>
          </State>
        ))}
      </Specimen>
      <Specimen
        title="Environment chip"
        description="Green for production, amber for everything else. Choose one to switch."
      >
        <State label="Campaigns view">
          <EnvironmentChip {...chip} />
        </State>
        <State label="Developer view">
          <EnvironmentChip {...chip} size="short" />
        </State>
        <State label="Collapsed">
          <EnvironmentChip {...chip} size="dot" />
        </State>
        <State label="Hover" force="hover">
          <EnvironmentChip {...chip} />
        </State>
        <State label="Focus" force="focus-visible">
          <EnvironmentChip {...chip} />
        </State>
        <State label="While switching">
          <EnvironmentChip {...chip} disabled />
        </State>
      </Specimen>
    </>
  );
}

const steps = setupSteps({ keys: 0, testEmails: 0, contacts: 0, domains: [] });

export function SetupCards() {
  return (
    <Specimen
      title="Setup card"
      description="The next step of the first setup. Later hides it until the step after, and the last step removes it for good."
      motion="Leaves in 260ms with panel · ring fills with move"
      replay
    >
      {steps.map((step, index) => (
        <State key={step.id} label={`Step ${index + 1}`}>
          <div className={styles.row}>
            <AnnouncementCard
              compact
              chip={`Setup · ${index} of ${steps.length}`}
              action={step.action}
              glow={step.glow}
              onDismiss={none}
            >
              {step.text}
            </AnnouncementCard>
          </div>
        </State>
      ))}
      {steps.map((step, index) => (
        <State key={step.id} label={`Collapsed, ${index} of ${steps.length}`}>
          <ProgressRing label="Setup" value={(index / steps.length) * 100} />
        </State>
      ))}
    </Specimen>
  );
}

const quotas: [string, Quota | undefined][] = [
  ['Almost nothing sent', { used: 38, limit: 5000 }],
  ['Half used', { used: 2512, limit: 5000 }],
  ['From 80%', { used: 4180, limit: 5000 }],
  ['Almost used up', { used: 4862, limit: 5000 }],
  ['While the number loads', undefined],
];
const person = { name: 'Maya Okafor', role: 'Owner', organization: 'Northwind Studio' };

export function PersonCards() {
  return (
    <Specimen
      title="Person card"
      description="Who is signed in, and how much of today's sending limit is used. Opens the account menu."
      motion="Line fills with move · colour 180ms"
    >
      {quotas.map(([label, quota]) => (
        <State key={label} label={label}>
          <div className={styles.row}>
            <PersonCard {...person} quota={quota} />
          </div>
        </State>
      ))}
      <State label="No daily limit">
        <div className={styles.row}>
          <PersonCard {...person} quota={null} />
        </div>
      </State>
      <State label="Hover" force="hover">
        <div className={styles.row}>
          <PersonCard {...person} quota={quotas[1]![1]} />
        </div>
      </State>
      <State label="Focus" force="focus-visible">
        <div className={styles.row}>
          <PersonCard {...person} quota={quotas[1]![1]} />
        </div>
      </State>
      <State label="Collapsed">
        <div className={styles.small}>
          <PersonCard {...person} quota={quotas[1]![1]} collapsed />
        </div>
      </State>
    </Specimen>
  );
}

const groups = [
  ['Notifications', Bell],
  ['Marketing', Send],
  ['Email', Mail],
  ['Monitoring', Gauge],
  ['Configuration', SlidersHorizontal],
] as const;

export function Rail() {
  const [picked, setPicked] = useState<string>('Monitoring');
  const tile = { icon: Gauge, label: 'Monitoring', highlight: 'part-tile' };
  return (
    <Specimen
      title="Rail"
      description="The five page groups of the Developer view. It stays dark in both themes."
      motion="Marker slides with slide · icon 600ms, once"
    >
      <State label="Choose a group">
        <div data-theme="dark" className={styles.rail}>
          {groups.map(([label, icon]) => (
            <RailTile
              key={label}
              icon={icon}
              label={label}
              open={picked === label}
              highlight="part-rail"
              onClick={() => setPicked(label)}
            />
          ))}
        </div>
      </State>
      <State label="Rest">
        <div data-theme="dark" className={styles.rail}>
          <RailTile {...tile} />
        </div>
      </State>
      {forced.map((force) => (
        <State key={force} label={stateNames[force]} force={force}>
          <div data-theme="dark" className={styles.rail}>
            <RailTile {...tile} />
          </div>
        </State>
      ))}
      <State label="Selected">
        <div data-theme="dark" className={styles.rail}>
          <RailTile {...tile} open highlight="part-tile-open" />
        </div>
      </State>
    </Specimen>
  );
}

'use client';

import { Bell, CalendarClock, Globe, Send, ShieldCheck, Split, UserRound, Zap } from 'lucide-react';
import { useState } from 'react';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '../../../components/ds/accordion';
import { StatusPill } from '../../../components/ds/badge';
import { Button } from '../../../components/ds/button';
import { ChoiceCard, ChoiceCardCheckbox, ChoiceCards } from '../../../components/ds/choice-card';
import { AppliedFilter, FilterChip, FilterChips } from '../../../components/ds/filter-chip';
import { Segment, Segmented } from '../../../components/ds/segmented';
import { StepPanel, Stepper } from '../../../components/ds/stepper';
import { Switch } from '../../../components/ds/switch';
import { Specimen, State } from '../specimen';
import { BothThemes, States } from './selection-parts';
import styles from './selection.module.css';

const questions = [
  [
    'Why is my domain still pending?',
    'DNS changes can take up to a day. We check every ten minutes.',
  ],
  [
    'Can I send before it is verified?',
    'Yes, to yourself and your team. Everyone else has to wait.',
  ],
  [
    'What happens when an email bounces?',
    'The address goes to Suppressions, so you never send to it twice.',
  ],
] as const;

export function AccordionSpecimen() {
  return (
    <Specimen
      title="Accordion"
      description="A list that opens in place. The first keeps a single row open, the second as many as you like."
      motion="in 200ms · out 150ms · rows 0fr to 1fr ease-panel · chevron 90°"
      layout="block"
    >
      <BothThemes>
        <Accordion type="single" collapsible defaultValue={questions[0][0]}>
          {questions.map(([question, answer]) => (
            <AccordionItem key={question} value={question}>
              <AccordionTrigger>{question}</AccordionTrigger>
              <AccordionContent>{answer}</AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
        <Accordion type="multiple" defaultValue={['sending']}>
          <AccordionItem value="profile">
            <AccordionTrigger icon={<UserRound />} description="Maya Okafor, Owner">
              Profile
            </AccordionTrigger>
            <AccordionContent>Your name, email address and photo.</AccordionContent>
          </AccordionItem>
          <AccordionItem value="sending">
            <AccordionTrigger
              icon={<Globe />}
              description="mail.northwind.example"
              trailing={<StatusPill tone="sage">Verified</StatusPill>}
            >
              Sending
            </AccordionTrigger>
            <AccordionContent>
              Every campaign goes out from this domain unless you choose another.
            </AccordionContent>
          </AccordionItem>
          <AccordionItem value="security" disabled>
            <AccordionTrigger icon={<ShieldCheck />} description="Only an owner can open this">
              Security
            </AccordionTrigger>
            <AccordionContent>Two-step sign-in.</AccordionContent>
          </AccordionItem>
        </Accordion>
      </BothThemes>
      <States>
        <State label="Hover" force="hover">
          <SmallAccordion />
        </State>
        <State label="Focus" force="focus-visible">
          <SmallAccordion />
        </State>
      </States>
    </Specimen>
  );
}

function SmallAccordion() {
  return (
    <Accordion type="single" collapsible className={styles.small}>
      <AccordionItem value="one">
        <AccordionTrigger>Notifications</AccordionTrigger>
        <AccordionContent>A summary every Monday.</AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

const importSteps = [
  { label: 'Upload', description: 'contacts.csv' },
  { label: 'Match columns', description: 'Email, name and city' },
  { label: 'Review', description: 'Nothing is added before this' },
  { label: 'Done', description: 'Beta testers' },
];
const importText = [
  ['Upload a file', 'contacts.csv has 412 rows and 3 columns.'],
  ['Match columns', 'Email, first name and city were matched for you.'],
  ['Review', '409 new contacts, 2 already here and 1 with no email address.'],
  ['All done', '409 contacts are in Beta testers.'],
] as const;

function ImportWizard({ vertical }: { vertical?: boolean }) {
  const [step, setStep] = useState(1);
  const [title, text] = importText[step]!;
  return (
    <div className={styles.wizard}>
      <Stepper
        label="Import contacts"
        steps={importSteps}
        current={step}
        orientation={vertical ? 'vertical' : 'responsive'}
      />
      <StepPanel step={step} className={styles.wizardPanel}>
        <h3>{title}</h3>
        <p className={styles.copy}>{text}</p>
      </StepPanel>
      <div className={styles.actions}>
        <Button variant="ghost" size="sm" disabled={step === 0} onClick={() => setStep(step - 1)}>
          Back
        </Button>
        <Button variant="primary" size="sm" disabled={step === 3} onClick={() => setStep(step + 1)}>
          Continue
        </Button>
      </div>
    </div>
  );
}

export function StepperSpecimen() {
  return (
    <Specimen
      title="Stepper"
      description="Where you are in a wizard. Press Continue and Back: the content moves the way you are going."
      motion="content 8px and fade: in 250ms · out 150ms ease-out · line grows 200ms ease-panel"
      layout="block"
    >
      <ImportWizard />
      <BothThemes>
        <ImportWizard vertical />
      </BothThemes>
      <States>
        <State label="A step that needs attention">
          <Stepper
            label="Import with a problem"
            steps={[
              { label: 'Upload' },
              { label: 'Match columns', description: 'Pick the email column' },
            ]}
            current={1}
            invalid
            orientation="vertical"
          />
        </State>
      </States>
    </Specimen>
  );
}

function Removable() {
  const [filters, setFilters] = useState([
    ['List', 'Newsletter'],
    ['Sent', 'Last 30 days'],
  ]);
  return (
    <FilterChips label="Filters in use">
      {filters.map(([name, value]) => (
        <AppliedFilter
          key={name}
          name={name!}
          onRemove={() => setFilters(filters.filter((item) => item[0] !== name))}
        >
          {value}
        </AppliedFilter>
      ))}
      {!filters.length && <span className={styles.copy}>No filters. Press Replay.</span>}
    </FilterChips>
  );
}

export function FilterChipSpecimen() {
  return (
    <Specimen
      title="Filter chip"
      description="Turns one filter on or off. A row of them wraps."
      motion="colour 150ms ease-soft · press 0.97 in 100ms"
      layout="block"
      replay
    >
      <States>
        <State label="Rest">
          <FilterChip>Drafts</FilterChip>
        </State>
        <State label="Hover" force="hover">
          <FilterChip>Drafts</FilterChip>
        </State>
        <State label="Pressed" force="hover active">
          <FilterChip>Drafts</FilterChip>
        </State>
        <State label="Focus" force="focus-visible">
          <FilterChip>Drafts</FilterChip>
        </State>
        <State label="Chosen">
          <FilterChip defaultSelected>Drafts</FilterChip>
        </State>
        <State label="Chosen, hover" force="hover">
          <FilterChip defaultSelected>Drafts</FilterChip>
        </State>
        <State label="Disabled">
          <FilterChip disabled>Drafts</FilterChip>
        </State>
        <State label="Removable">
          <Removable />
        </State>
      </States>
      <BothThemes>
        <FilterChips label="Contacts">
          <FilterChip defaultSelected count={4906}>
            Opened in 30 days
          </FilterChip>
          <FilterChip count={318}>New this month</FilterChip>
          <FilterChip count={412}>Beta testers</FilterChip>
          <FilterChip icon={<Bell />}>Replied</FilterChip>
        </FilterChips>
      </BothThemes>
    </Specimen>
  );
}

export function ChoiceCardSpecimen() {
  return (
    <Specimen
      title="Choice card"
      description="A choice that needs a few words. The chosen card turns over to the opposite colour, and its mark says it is chosen."
      motion="colour 150ms ease-soft · dot 0.6 to 1 in 150ms ease-out"
      layout="block"
    >
      <BothThemes>
        <ChoiceCards label="How to send" defaultValue="now">
          <ChoiceCard
            value="now"
            icon={<Send />}
            badge="Fastest"
            title="All at once"
            description="Everyone gets it within a few minutes."
          />
          <ChoiceCard
            value="local"
            icon={<CalendarClock />}
            badge="24 hours"
            title="By time zone"
            description="It arrives at 9:00 where each person lives."
          />
          <ChoiceCard
            value="test"
            icon={<Split />}
            badge="4 hours"
            title="A/B test"
            description="Try two subjects, then send the better one."
          />
          <ChoiceCard
            value="smart"
            icon={<Zap />}
            badge="Scale plan"
            title="Best time"
            description="Picks the hour each person usually opens."
            disabled
          />
        </ChoiceCards>
      </BothThemes>
      <div className={styles.columns}>
        <ChoiceCards label="Plan" defaultValue="growth">
          <ChoiceCard
            value="starter"
            badge="Monthly"
            title="Starter"
            detail="5,000"
            description="emails a day"
          />
          <ChoiceCard
            value="growth"
            badge="Current"
            title="Growth"
            detail="50,000"
            description="emails a day"
          />
        </ChoiceCards>
        <div role="group" aria-label="Reports" className={styles.cards}>
          <ChoiceCardCheckbox
            defaultChecked
            icon={<Bell />}
            title="Weekly summary"
            description="Every Monday at 9:00."
          />
          <ChoiceCardCheckbox
            icon={<ShieldCheck />}
            title="Bounce alerts"
            description="As soon as the rate passes 2%."
          />
        </div>
      </div>
      <States>
        <State label="Hover" force="hover">
          <ChoiceCardCheckbox title="Weekly summary" description="Every Monday." />
        </State>
        <State label="Focus" force="focus-visible">
          <ChoiceCardCheckbox title="Weekly summary" description="Every Monday." />
        </State>
        <State label="Chosen, focus" force="focus-visible">
          <ChoiceCardCheckbox defaultChecked title="Weekly summary" description="Every Monday." />
        </State>
        <State label="Disabled">
          <ChoiceCardCheckbox disabled title="Weekly summary" description="Every Monday." />
        </State>
      </States>
    </Specimen>
  );
}

const campaigns = [
  { name: 'October product update', status: 'Sent', detail: '8,240 sent', list: 'Newsletter' },
  { name: 'Autumn sale, last call', status: 'Sent', detail: '3,120 sent', list: 'Customers' },
  { name: 'Welcome to Northwind', status: 'Scheduled', detail: 'Thu 14:30', list: 'Newsletter' },
  { name: 'Webinar invitation', status: 'Scheduled', detail: 'Mon 09:00', list: 'Beta testers' },
  { name: 'Year in review', status: 'Draft', detail: 'Edited 2h', list: 'Newsletter' },
  { name: 'Holiday hours', status: 'Draft', detail: 'Edited 1d', list: 'Customers' },
];
const tones = { Sent: 'sage', Scheduled: 'blue', Draft: 'neutral' } as const;

export function SelectionInUse() {
  const [status, setStatus] = useState('All');
  const [lists, setLists] = useState<string[]>([]);
  const count = (name: string) => campaigns.filter((item) => item.status === name).length;
  const shown = campaigns.filter(
    (item) =>
      (status === 'All' || item.status === status) && (!lists.length || lists.includes(item.list)),
  );
  return (
    <Specimen
      title="In use"
      description="A campaign filter bar and a settings block, with sample data. Both work."
      layout="block"
    >
      <div className={styles.inUse}>
        <div className={styles.sheet}>
          <div className={styles.bar}>
            <Segmented label="Status" size="sm" value={status} onValueChange={setStatus}>
              <Segment value="All" count={campaigns.length}>
                All
              </Segment>
              <Segment value="Sent" count={count('Sent')}>
                Sent
              </Segment>
              <Segment value="Scheduled" count={count('Scheduled')}>
                Scheduled
              </Segment>
              <Segment value="Draft" count={count('Draft')}>
                Drafts
              </Segment>
            </Segmented>
            <FilterChips label="Lists">
              {['Newsletter', 'Customers', 'Beta testers'].map((list) => (
                <FilterChip
                  key={list}
                  selected={lists.includes(list)}
                  onSelectedChange={(on) =>
                    setLists(on ? [...lists, list] : lists.filter((item) => item !== list))
                  }
                >
                  {list}
                </FilterChip>
              ))}
            </FilterChips>
          </div>
          <ul className={styles.campaigns}>
            {shown.map((item) => (
              <li key={item.name}>
                <span className={styles.campaign}>
                  <strong>{item.name}</strong>
                  <small>{item.list}</small>
                </span>
                <span className={styles.when}>{item.detail}</span>
                <StatusPill tone={tones[item.status as keyof typeof tones]}>
                  {item.status}
                </StatusPill>
              </li>
            ))}
            {!shown.length && <li className={styles.none}>No campaigns match these filters.</li>}
          </ul>
        </div>
        <div className={styles.sheet}>
          <div className={styles.block}>
            <h3>Sending</h3>
            <p className={styles.copy}>For every new campaign from Northwind Studio.</p>
          </div>
          <div className={styles.settings}>
            <Switch
              defaultChecked
              label="Track opens"
              description="See who opened each campaign."
            />
            <Switch
              defaultChecked
              label="Track clicks"
              description="Links go through mail.northwind.example."
            />
            <Switch
              label="Weekly summary"
              description="Sent to Maya Okafor every Monday at 9:00."
            />
          </div>
        </div>
      </div>
    </Specimen>
  );
}

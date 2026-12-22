'use client';

import { useId, useState } from 'react';
import { StatusPill } from '../../../components/ds/badge';
import { Button } from '../../../components/ds/button';
import { ChoiceCard, ChoiceCards } from '../../../components/ds/choice-card';
import { DatePicker, TimeSelect } from '../../../components/ds/date-picker';
import { FieldRow } from '../../../components/ds/form-layout';
import { Switch } from '../../../components/ds/switch';
import { Field, Input } from '../../../components/ds/text-field';
import {
  ReviewItem,
  ReviewList,
  Wizard,
  WizardDone,
  type WizardStep,
} from '../../../components/ds/wizard';
import { Specimen } from '../specimen';
import { Example, Phone, Themes, pause } from './patterns-parts';
import styles from './patterns.module.css';

const lists = {
  newsletter: { name: 'Newsletter', people: '8,240', about: 'Everyone who signed up on the site' },
  customers: { name: 'Customers', people: '3,120', about: 'Bought something at least once' },
  beta: { name: 'Beta testers', people: '412', about: 'Get new things first' },
};
type List = keyof typeof lists;

const sayDay = (day: string) =>
  new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));

function NewCampaign({
  placement,
  filled = false,
  defaultStep,
  fails = false,
}: {
  placement?: 'top' | 'left';
  filled?: boolean;
  defaultStep?: number;
  fails?: boolean;
}) {
  const [run, setRun] = useState(0);
  const id = useId();
  const [list, setList] = useState<List | ''>(filled ? 'newsletter' : '');
  const [name, setName] = useState(filled ? 'Webinar invitation' : '');
  const [subject, setSubject] = useState(filled ? 'You are invited: planning a calmer 2027' : '');
  const [when, setWhen] = useState<'now' | 'later'>('later');
  const [day, setDay] = useState<string | null>('2026-10-26');
  const [time, setTime] = useState('09:00');
  const chosen = list ? lists[list] : undefined;
  const leaves = when === 'now' ? 'now' : `${sayDay(day ?? '2026-10-26')} at ${time}`;

  const steps: WizardStep[] = [
    {
      label: 'Audience',
      summary: chosen?.name ?? 'Who gets it',
      title: 'Who is this for?',
      description: 'People who unsubscribed are left out on their own.',
      errors: list ? [] : [{ id: `${id}-lists`, message: 'Choose who gets this campaign.' }],
      content: () => (
        <ChoiceCards
          id={`${id}-lists`}
          tabIndex={-1}
          label="Audience"
          value={list}
          onValueChange={(next) => setList(next as List)}
        >
          {Object.entries(lists).map(([value, { name: title, people, about }]) => (
            <ChoiceCard
              key={value}
              value={value}
              title={title}
              description={about}
              detail={people}
            />
          ))}
        </ChoiceCards>
      ),
    },
    {
      label: 'Content',
      summary: 'Name and subject',
      title: 'What does it say?',
      description: 'You can change the email itself after this.',
      errors: [
        ...(name.trim() ? [] : [{ id: `${id}-name`, message: 'Give the campaign a name.' }]),
        ...(subject.trim() ? [] : [{ id: `${id}-subject`, message: 'Write a subject line.' }]),
      ],
      content: ({ showErrors }) => (
        <>
          <Field
            id={`${id}-name`}
            label="Campaign name"
            help="Only your team sees this."
            error={showErrors && !name.trim() && 'Give the campaign a name.'}
          >
            <Input
              value={name}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field
            id={`${id}-subject`}
            label="Subject line"
            count={{ value: subject.length, max: 78 }}
            error={showErrors && !subject.trim() && 'Write a subject line.'}
          >
            <Input
              value={subject}
              autoComplete="off"
              onChange={(event) => setSubject(event.target.value)}
            />
          </Field>
        </>
      ),
    },
    {
      label: 'Schedule',
      summary: 'When it leaves',
      title: 'When should it leave?',
      description: 'Northwind Studio is on Berlin time, UTC+1.',
      content: () => (
        <>
          <ChoiceCards
            label="Schedule"
            value={when}
            onValueChange={(next) => setWhen(next as 'now' | 'later')}
          >
            <ChoiceCard value="now" title="Send now" description="Leaves as soon as you confirm" />
            <ChoiceCard value="later" title="Pick a time" description="Pause it any time before" />
          </ChoiceCards>
          <FieldRow>
            <Field label="Date">
              <DatePicker
                value={day}
                onValueChange={setDay}
                today="2026-10-22"
                min="2026-10-22"
                disabled={when === 'now'}
              />
            </Field>
            <Field label="Time">
              <TimeSelect value={time} onValueChange={setTime} disabled={when === 'now'} />
            </Field>
          </FieldRow>
        </>
      ),
    },
    {
      label: 'Review',
      summary: 'Check and confirm',
      title: 'Ready to go?',
      description: 'Have a last look. You can still go back to any part.',
      continueLabel: when === 'now' ? 'Send campaign' : 'Schedule campaign',
      onContinue: async () => {
        await pause(1300);
        if (fails)
          throw new Error('The campaign was not scheduled. Your answers are kept, try again.');
      },
      content: ({ goTo }) => (
        <ReviewList>
          <ReviewItem
            label="Audience"
            detail={chosen && `${chosen.people} people`}
            onEdit={() => goTo(0)}
          >
            {chosen?.name ?? 'Not chosen'}
          </ReviewItem>
          <ReviewItem label="Subject" detail={name} onEdit={() => goTo(1)}>
            {subject}
          </ReviewItem>
          <ReviewItem label="From" detail="hello@mail.northwind.example">
            Northwind Studio
          </ReviewItem>
          <ReviewItem label="Leaves" detail="Berlin, UTC+1" onEdit={() => goTo(2)}>
            {when === 'now' ? 'As soon as you confirm' : leaves}
          </ReviewItem>
        </ReviewList>
      ),
    },
  ];

  return (
    <Wizard
      key={run}
      label="New campaign"
      headingLevel={3}
      placement={placement}
      defaultStep={defaultStep}
      steps={steps}
      onCancel={() => undefined}
      done={
        <WizardDone
          headingLevel={3}
          title={when === 'now' ? 'The campaign is on its way' : 'The campaign is scheduled'}
          actions={
            <>
              <Button variant="primary">See the campaign</Button>
              <Button variant="ghost" onClick={() => setRun(run + 1)}>
                Make another
              </Button>
            </>
          }
        >
          {name || 'Webinar invitation'} leaves {leaves}, to {chosen?.people ?? '8,240'} people.
        </WizardDone>
      }
    />
  );
}

function LiveWizard() {
  const [fails, setFails] = useState(false);
  return (
    <div className={styles.live}>
      <NewCampaign fails={fails} />
      <div className={styles.knobs}>
        <Switch
          label="Make the last step fail"
          size="sm"
          checked={fails}
          onCheckedChange={setFails}
        />
        <StatusPill>Continue without an answer to see the error</StatusPill>
      </div>
    </div>
  );
}

export function WizardSpecimens() {
  return (
    <>
      <Specimen
        title="Wizard"
        description="A long form in a few steps. Each step asks one question, Back keeps every answer, and the last step shows them all before anything happens."
        motion="step body moves 8 in the direction of travel, 250ms ease-panel in, 150ms ease-soft out · button waits with a spinner"
        replay
        layout="block"
      >
        <LiveWizard />
      </Specimen>
      <Specimen
        title="Wizard, steps at the left"
        description="For a page of its own, where there is room beside the form."
        layout="block"
      >
        <Themes stacked>{() => <NewCampaign placement="left" filled defaultStep={1} />}</Themes>
      </Specimen>
      <Specimen
        title="Wizard, review and done"
        description="The review step reads back every answer with a way to change it. Then one check, one sentence and what to do next."
        motion="check draws 250ms ease-panel"
        layout="block"
      >
        <Themes>
          {() => (
            <>
              <Example label="Review">
                <NewCampaign filled defaultStep={3} />
              </Example>
              <Example label="Done">
                <NewCampaign filled defaultStep={4} />
              </Example>
            </>
          )}
        </Themes>
      </Specimen>
      <Specimen
        title="Wizard on a phone"
        description="A bar in as many parts as there are steps takes the place of the names."
        layout="block"
      >
        <Themes>
          {(theme) => (
            <Phone>
              <div className={styles.phoneStack}>
                <NewCampaign filled defaultStep={theme === 'dark' ? 0 : 3} />
              </div>
            </Phone>
          )}
        </Themes>
      </Specimen>
    </>
  );
}

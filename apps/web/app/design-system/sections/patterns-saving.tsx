'use client';

import { useRef, useState } from 'react';
import { Button } from '../../../components/ds/button';
import { useLeaveGuard } from '../../../components/ds/leave-guard';
import {
  ChangedMark,
  FieldNote,
  SaveStatus,
  useAutoSave,
} from '../../../components/ds/save-status';
import { Switch } from '../../../components/ds/switch';
import { Field, Input } from '../../../components/ds/text-field';
import { TextLink } from '../../../components/ds/text-link';
import { UnsavedBar } from '../../../components/ds/unsaved-bar';
import { FieldRow, FormCard, FormSection } from '../../../components/ds/form-layout';
import { Specimen } from '../specimen';
import { Example, Themes, pause } from './patterns-parts';
import styles from './patterns.module.css';

function LiveSave() {
  const [name, setName] = useState('Northwind Studio');
  const [online, setOnline] = useState(true);
  const reachable = useRef(true);
  const connect = (now: boolean) => {
    reachable.current = now;
    setOnline(now);
  };
  const [slow, setSlow] = useState(true);
  const status = useAutoSave(async () => {
    await pause(slow ? 1100 : 120);
    if (!reachable.current) throw new Error('offline');
  });
  return (
    <div className={styles.live}>
      <FieldNote
        note={
          <SaveStatus
            state={status.state}
            time={status.time}
            onRetry={() => {
              connect(true);
              void status.retry();
            }}
          />
        }
      >
        <Field label="Sender name" help="People see this name in their inbox.">
          <Input
            value={name}
            autoComplete="off"
            onChange={(event) => {
              setName(event.target.value);
              status.change(event.target.value);
            }}
          />
        </Field>
      </FieldNote>
      <div className={styles.knobs}>
        <Switch label="Slow connection" size="sm" checked={slow} onCheckedChange={setSlow} />
        <Switch
          label="Make it fail"
          size="sm"
          checked={!online}
          onCheckedChange={(fail) => connect(!fail)}
        />
      </div>
    </div>
  );
}

const still = [
  ['At rest', 'idle'],
  ['Saving, after 300ms', 'saving'],
  ['Saved', 'saved'],
  ['Failed, keeps what you typed', 'failed'],
] as const;

const saved = {
  name: 'Northwind Studio',
  address: 'hello@mail.northwind.example',
};

function UnsavedForm() {
  const [stored, setStored] = useState(saved);
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [fails, setFails] = useState(false);
  const [error, setError] = useState<string>();
  const [links, setLinks] = useState(false);
  const running = useRef(false);
  const changed = (Object.keys(stored) as (keyof typeof saved)[]).filter(
    (key) => draft[key] !== stored[key],
  );
  const guard = useLeaveGuard(changed.length > 0, { links });
  const set = (key: keyof typeof saved) => ({
    value: draft[key],
    autoComplete: 'off',
    onChange: (event: { target: { value: string } }) =>
      setDraft({ ...draft, [key]: event.target.value }),
  });
  const save = async () => {
    if (running.current) return;
    running.current = true;
    setSaving(true);
    await pause(900);
    if (fails) setError('Not saved. Try again.');
    else {
      setError(undefined);
      setStored(draft);
    }
    setSaving(false);
    running.current = false;
  };
  return (
    <div className={styles.unsaved}>
      <FormCard
        onSubmit={(event) => {
          event.preventDefault();
          if (changed.length) void save();
        }}
      >
        <FormSection
          headingLevel={3}
          title="Sending"
          description="How your emails introduce themselves."
        >
          <FieldRow>
            <FieldNote note={changed.includes('name') && <ChangedMark />}>
              <Field label="Sender name">
                <Input {...set('name')} />
              </Field>
            </FieldNote>
            <FieldNote note={changed.includes('address') && <ChangedMark />}>
              <Field label="Reply address">
                <Input {...set('address')} />
              </Field>
            </FieldNote>
          </FieldRow>
        </FormSection>
        <UnsavedBar
          className={styles.barRoom}
          count={changed.length}
          saving={saving}
          error={error}
          nudge={guard.nudge}
          onSave={save}
          onDiscard={() => {
            setDraft(stored);
            setError(undefined);
          }}
        />
      </FormCard>
      <div className={styles.knobs}>
        <Button size="sm" variant="outline" onClick={() => guard.mayLeave()}>
          Try to leave
        </Button>
        <Switch label="Make it fail" size="sm" checked={fails} onCheckedChange={setFails} />
        <Switch label="Guard real links" size="sm" checked={links} onCheckedChange={setLinks} />
        <TextLink href="/design-system/feedback" arrow>
          Go to Feedback
        </TextLink>
      </div>
    </div>
  );
}

const nothing = () => undefined;

export function SavingSpecimens() {
  return (
    <>
      <Specimen
        title="Save status"
        description="For settings that save as you type. Edit the name and pause: the line at the right says how it went, and the field never moves."
        motion="saves 600ms after the last key · spinner after 300ms, kept 500ms · text fades 150ms ease-soft"
        layout="block"
      >
        <LiveSave />
        <Themes>
          {() => (
            <div className={styles.statuses}>
              {still.map(([label, state]) => (
                <Example key={state} label={label}>
                  <FieldNote note={<SaveStatus state={state} time="14:02" onRetry={nothing} />}>
                    <Field label="Sender name">
                      <Input
                        readOnly={false}
                        defaultValue={state === 'idle' ? 'Northwind Studio' : 'Northwind News'}
                      />
                    </Field>
                  </FieldNote>
                </Example>
              ))}
            </div>
          )}
        </Themes>
      </Specimen>
      <Specimen
        title="Unsaved changes bar"
        description="One per form. It rises on the first change and stays until you save or discard. Try to leave and it shakes once."
        motion="in 200ms ease-panel, up 28 · out 150ms ease-soft · shake once 320ms with an amber edge for 900ms"
        layout="block"
      >
        <UnsavedForm />
        <Themes>
          {() => (
            <div className={styles.bars}>
              <UnsavedBar count={2} shortcut={false} onSave={nothing} onDiscard={nothing} />
              <UnsavedBar count={1} saving shortcut={false} onSave={nothing} onDiscard={nothing} />
              <UnsavedBar
                count={2}
                error="Not saved. Try again."
                shortcut={false}
                onSave={nothing}
                onDiscard={nothing}
              />
            </div>
          )}
        </Themes>
      </Specimen>
    </>
  );
}

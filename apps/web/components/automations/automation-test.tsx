'use client';

import { CircleCheck, FlaskConical, Send } from 'lucide-react';
import { useDeferredValue, useEffect, useRef, useState } from 'react';
import { api, isMissing, useAction, useApi } from '../../lib/api';
import { momentText } from '../campaign-model';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { ChoiceCard, ChoiceCards } from '../ds/choice-card';
import { Combobox } from '../ds/combobox';
import {
  Drawer,
  DrawerBody,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
} from '../ds/drawer';
import { Switch } from '../ds/switch';
import { Field, Input } from '../ds/text-field';
import { TextLink } from '../ds/text-link';
import { JsonEditor } from '../json-editor';
import { cursorSize, type CursorPage } from '../sending-list';
import { message } from '../sending-parts';
import { objectProblem } from '../workflows/json-problem';
import type { StepError } from '../workflows/run-text';
import { SimulatedSteps, type SimulatedStep } from '../workflows/simulated-steps';
import { SaveFirst } from '../workflows/test-panel';
import styles from '../workflows/test-panel.module.css';
import { kindName } from '../workflows/steps';
import { refusals, runsPath, type RunRow } from './run-text';
import { eventHelp, isEventName, secondsText, type Definition } from './sequence';

type Mode = 'simulate' | 'send';
type Contact = { id: string; email: string; first_name?: string | null; last_name?: string | null };
type Simulation = {
  status: string;
  steps: {
    key: string;
    type: string;
    status: string;
    started_at: string;
    completed_at: string;
    output?: Record<string, unknown> | null;
    error?: StepError;
  }[];
  emails: Record<string, unknown>[];
};
type Outcome =
  | { mode: 'simulate'; simulation: Simulation }
  | { mode: 'send'; name: string; contact: string; at: number }
  | { mode: 'failed'; error: unknown };

const nameOf = ({ first_name, last_name }: Contact) =>
  [first_name, last_name].filter(Boolean).join(' ') || undefined;

const kinds: Record<string, string> = { send_email: 'email', delay: 'wait' };
const states: Record<string, string> = {
  completed: 'would_run',
  skipped: 'skipped',
  waiting: 'would_wait',
  failed: 'would_fail',
};

function describe({ steps, emails }: Simulation, definition: Definition) {
  const saved = new Map(definition.steps.map((step) => [step.id, step]));
  const words = new Map<string, string>();
  const shown = steps.map((step): SimulatedStep => {
    const own = saved.get(step.key);
    const { output, type, status } = step;
    const reason = refusals[String(output?.reason)];
    const at = momentText(step.completed_at);
    let text = 'Would run';
    if (status === 'failed') text = 'Would fail';
    else if (status === 'skipped') text = `Skipped${reason ? `, because ${reason}` : ''}`;
    else if (type === 'send_email') text = `Would be sent to ${String(output?.to)}, ${at}`;
    else if (type === 'delay') text = `Would wait ${secondsText(own?.seconds) ?? `until ${at}`}`;
    else if (type === 'condition') text = `The answer is ${output?.condition_met ? 'yes' : 'no'}`;
    else if (type === 'wait_for_event')
      text = output?.received
        ? `${String(output.event_name)} arrives`
        : `${String(output?.event_name)} does not arrive, so time is up ${at}`;
    words.set(step.key, text);
    return {
      id: step.key,
      name: own?.name ?? kindName(type),
      type: kinds[type] ?? type,
      status: states[status] ?? 'would_run',
      reason: null,
      content: emails.find((email) => email.step === step.key) ?? null,
      error: step.error ?? null,
    };
  });
  return { steps: shown, say: (step: SimulatedStep) => words.get(step.id) ?? '' };
}

function Arrival({
  automation,
  outcome,
  enabled,
  trigger,
  onOpenRun,
}: {
  automation: string;
  outcome: Extract<Outcome, { mode: 'send' }>;
  enabled: boolean;
  trigger: string;
  onOpenRun: (run: string) => void;
}) {
  const query = useApi<CursorPage<RunRow>>(`${runsPath(automation)}?limit=${cursorSize}`, 2000);
  const starts = outcome.name === trigger;
  const run = query.data?.data.find(
    ({ contact, created_at }) =>
      contact.id === outcome.contact && Date.parse(created_at) >= outcome.at,
  );
  return (
    <section className={styles.result} aria-label="Result">
      <div className={styles.accepted}>
        <h3>
          <CircleCheck size={16} aria-hidden="true" />
          Event accepted
        </h3>
        {starts && run && (
          <Button size="sm" variant="outline" onClick={() => onOpenRun(run.id)}>
            Open the run
          </Button>
        )}
      </div>
      {!starts ? (
        <p className={styles.note}>
          This event does not start this automation. A run that waits for it goes on.
        </p>
      ) : !enabled ? (
        <Banner tone="amber">This automation is paused, so the event starts no run here.</Banner>
      ) : (
        !run && <p className={styles.note}>The run starts in a moment.</p>
      )}
    </section>
  );
}

type Props = {
  open: boolean;
  id: string;
  definition: Definition;
  enabled: boolean;
  writable: boolean;
  dirty: boolean;
  saving: boolean;
  invalid: boolean;
  onSave: () => void;
  onEdit: (step: string) => void;
  onOpenRun: (run: string) => void;
  onClose: () => void;
};

function Test({
  id,
  definition,
  enabled,
  writable,
  dirty,
  saving,
  invalid,
  onSave,
  onEdit,
  onOpenRun,
  onBusy,
}: Omit<Props, 'open' | 'onClose'> & { onBusy: (busy: boolean) => void }) {
  const [typed, setTyped] = useState('');
  const search = useDeferredValue(typed.trim());
  const people = useApi<{ data: Contact[] }>(
    `contacts?limit=20&page=1${search ? `&q=${encodeURIComponent(search)}` : ''}`,
    undefined,
    true,
  );
  const [mode, setMode] = useState<Mode>('simulate');
  const [chosen, setChosen] = useState<Contact>();
  const [name, setName] = useState(definition.trigger);
  const [data, setData] = useState('{}');
  const [arriving, setArriving] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<Outcome>();
  const [busy, setBusy] = useState(false);
  const send = useAction('automation-events', 'POST', false, { successMessage: false });
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (outcome) result.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [outcome]);

  const known = people.data?.data ?? [];
  const person = chosen ?? known[0];
  const found = [
    ...known,
    ...(chosen && !known.some((contact) => contact.id === chosen.id) ? [chosen] : []),
  ];
  const awaited = [
    ...new Set(
      definition.steps.flatMap(({ type, event }) =>
        type === 'wait_for_event' && event ? [event] : [],
      ),
    ),
  ];
  const wrong = objectProblem(data);
  const shown =
    outcome && (outcome.mode === mode || outcome.mode === 'failed') ? outcome : undefined;

  const run = async () => {
    if (!person) return;
    setBusy(true);
    onBusy(true);
    setOutcome(undefined);
    const payload = JSON.parse(data) as Record<string, unknown>;
    try {
      if (mode === 'simulate')
        setOutcome({
          mode,
          simulation: await api<Simulation>(`platform/automations/${id}/simulate`, 'POST', {
            contact_id: person.id,
            payload,
            events: Object.fromEntries(arriving.map((event) => [event, {}])),
          }),
        });
      else {
        const at = Date.now() - 5000;
        await send.mutateAsync({
          contact_id: person.id,
          name,
          data: payload,
          external_id: crypto.randomUUID(),
        });
        setOutcome({ mode, name, contact: person.id, at });
      }
    } catch (error) {
      setOutcome({ mode: 'failed', error });
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };
  const simulated = shown?.mode === 'simulate' ? describe(shown.simulation, definition) : undefined;

  return (
    <>
      <DrawerBody>
        <div className={styles.fields}>
          {dirty && <SaveFirst saving={saving} disabled={invalid} onSave={onSave} />}
          <ChoiceCards
            label="Kind of test"
            value={mode}
            disabled={busy}
            onValueChange={(next) => setMode(next as Mode)}
          >
            <ChoiceCard
              value="simulate"
              icon={<FlaskConical size={16} aria-hidden="true" />}
              title="Simulate"
              description="Shows what each step would do. Nothing is sent."
            />
            <ChoiceCard
              value="send"
              disabled={!writable}
              icon={<Send size={16} aria-hidden="true" />}
              title="Send test event"
              description="Starts every active automation that waits for this event."
            />
          </ChoiceCards>
          <Field
            label="Contact"
            help={
              people.data && !typed && !person ? (
                <TextLink href="/audience">Add a contact first</TextLink>
              ) : undefined
            }
          >
            <Combobox
              label="Contacts"
              placeholder="Search by email or name"
              options={found.map((contact) => ({
                value: contact.id,
                label: contact.email,
                hint: nameOf(contact),
                keywords: `${nameOf(contact) ?? ''} ${typed}`,
              }))}
              value={person?.id ?? null}
              loading={people.isPending}
              disabled={busy}
              empty="No contact matches"
              onQueryChange={setTyped}
              onValueChange={(value) => setChosen(found.find((contact) => contact.id === value))}
            />
          </Field>
          {mode === 'send' && (
            <Field
              label="Event name"
              error={isEventName(name) ? undefined : eventHelp}
              help="Send another event to continue a run that waits for it."
            >
              <Input
                mono
                value={name}
                maxLength={100}
                disabled={busy}
                spellCheck={false}
                autoCapitalize="none"
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          )}
          <div className={styles.payload}>
            <h3>Event data</h3>
            <JsonEditor value={data} onChange={setData} readOnly={busy} height={120} />
            {wrong && <p className={styles.note}>{wrong}</p>}
          </div>
          {mode === 'simulate' &&
            awaited.map((event) => (
              <Switch
                key={event}
                label={`${event} arrives`}
                description="Otherwise the wait ends when time is up."
                checked={arriving.includes(event)}
                disabled={busy}
                onCheckedChange={(on) =>
                  setArriving((now) =>
                    on ? [...now, event] : now.filter((other) => other !== event),
                  )
                }
              />
            ))}
          <div ref={result} className={styles.anchor}>
            {shown?.mode === 'failed' && (
              <Banner
                tone="red"
                title={mode === 'simulate' ? 'The simulation did not run' : 'The event was refused'}
              >
                {isMissing(shown.error) && mode === 'simulate'
                  ? 'The Rust email engine does not answer, or this automation is gone.'
                  : message(shown.error)}
              </Banner>
            )}
            {simulated && (
              <section className={styles.result} aria-label="Result">
                <h3>What would happen</h3>
                {!enabled && (
                  <Banner tone="amber">
                    This automation is paused, so a real event starts nothing yet.
                  </Banner>
                )}
                <SimulatedSteps steps={simulated.steps} say={simulated.say} onEdit={onEdit} />
              </section>
            )}
            {shown?.mode === 'send' && (
              <Arrival
                automation={id}
                outcome={shown}
                enabled={enabled}
                trigger={definition.trigger}
                onOpenRun={onOpenRun}
              />
            )}
          </div>
        </div>
      </DrawerBody>
      <DrawerFooter>
        <DrawerClose asChild>
          <Button variant="outline" disabled={busy}>
            Close
          </Button>
        </DrawerClose>
        <Button
          variant="primary"
          loading={busy}
          disabled={
            !person ||
            Boolean(wrong) ||
            (mode === 'simulate' ? dirty : !writable || !isEventName(name))
          }
          onClick={() => void run()}
        >
          {mode === 'simulate' ? 'Simulate' : 'Submit event'}
        </Button>
      </DrawerFooter>
    </>
  );
}

export function AutomationTest({ open, onClose, ...test }: Props) {
  const [busy, setBusy] = useState(false);
  return (
    <Drawer open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DrawerContent>
        <DrawerHeader
          title="Test automation"
          description="Tests always use the saved version."
          closeDisabled={busy}
        />
        <Test {...test} onBusy={setBusy} />
      </DrawerContent>
    </Drawer>
  );
}

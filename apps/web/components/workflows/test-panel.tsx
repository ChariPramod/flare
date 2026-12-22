'use client';

import { CircleCheck, FlaskConical, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, isMissing, pretty, useApi, type Session, type Workflow } from '../../lib/api';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ds/accordion';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { ChoiceCard, ChoiceCards } from '../ds/choice-card';
import { CodeBlock } from '../ds/code-block';
import { Combobox } from '../ds/combobox';
import {
  Drawer,
  DrawerBody,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
} from '../ds/drawer';
import { Segment, Segmented } from '../ds/segmented';
import { Field } from '../ds/text-field';
import { TextLink } from '../ds/text-link';
import { JsonEditor } from '../json-editor';
import type { CursorPage } from '../sending-list';
import { message, ProblemBanner } from '../sending-parts';
import { objectProblem } from './json-problem';
import { RunView } from './run-steps';
import type { RunSummary } from './run-text';
import { SimulatedSteps, type Simulation } from './simulated-steps';
import { samplePayload } from './steps';
import styles from './test-panel.module.css';
import { curlCode, sdkCode } from './trigger-code';

type Mode = 'simulate' | 'send';
type Accepted = { ids?: string[]; transactionId: string; recipients?: number };
type Outcome =
  | { mode: 'simulate'; simulation: Simulation }
  | { mode: 'send'; accepted: Accepted }
  | { mode: 'failed'; error: unknown };
type Subscriber = {
  subscriber_id: string;
  profile?: { firstName?: string | null; lastName?: string | null; email?: string | null };
};

const nameOf = ({ profile }: Subscriber) =>
  [profile?.firstName, profile?.lastName].filter(Boolean).join(' ') || profile?.email || undefined;

function StartedRun({
  workflow,
  accepted,
  onOpenRun,
}: {
  workflow: string;
  accepted: Accepted;
  onOpenRun: (run: string) => void;
}) {
  const query = useApi<CursorPage<RunSummary>>(
    `platform/workflows/${encodeURIComponent(workflow)}/runs?transaction_id=${encodeURIComponent(accepted.transactionId)}`,
    2000,
  );
  const [run] = query.data?.data ?? [];
  const activity = accepted.ids?.[0];
  return (
    <section className={styles.result} aria-label="Result">
      <div className={styles.accepted}>
        <h3>
          <CircleCheck size={16} aria-hidden="true" />
          Trigger accepted
        </h3>
        {run && (
          <Button size="sm" variant="outline" onClick={() => onOpenRun(run.id)}>
            Open the run
          </Button>
        )}
      </div>
      {activity && (
        <TextLink href={`/activity/${activity}`} arrow>
          See this trigger in Activity
        </TextLink>
      )}
      {query.error && !isMissing(query.error) && (
        <ProblemBanner title="The run did not load" error={query.error} />
      )}
      {run ? (
        <RunView workflow={workflow} id={run.id} />
      ) : (
        query.isSuccess && <p className={styles.note}>The run starts in a moment.</p>
      )}
    </section>
  );
}

function CodeSection({ name, to, payload }: { name: string; to: string; payload: unknown }) {
  const session = useApi<Session>('session');
  const [language, setLanguage] = useState('TypeScript');
  const environment = session.data?.principal.environmentId ?? '$FLARE_ENVIRONMENT_ID';
  const trigger = { name, to: to || 'subscriber-id', payload };
  const code = language === 'cURL' ? curlCode(trigger, environment) : sdkCode(trigger, environment);
  return (
    <Accordion type="single" collapsible>
      <AccordionItem value="code">
        <AccordionTrigger description="The same trigger, with this person and payload.">
          Use it in your code
        </AccordionTrigger>
        <AccordionContent>
          <div className={styles.code}>
            <Segmented size="sm" label="Language" value={language} onValueChange={setLanguage}>
              <Segment value="TypeScript">TypeScript</Segment>
              <Segment value="cURL">cURL</Segment>
            </Segmented>
            <CodeBlock language={language} code={code} />
          </div>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

export function SaveFirst({
  saving,
  disabled,
  onSave,
}: {
  saving: boolean;
  disabled: boolean;
  onSave: () => void;
}) {
  return (
    <Banner
      tone="amber"
      action={
        <Button size="sm" variant="outline" loading={saving} disabled={disabled} onClick={onSave}>
          Save now
        </Button>
      }
    >
      Save your changes first to test the latest version.
    </Banner>
  );
}

function Test({
  id,
  workflow,
  dirty,
  saving,
  invalid,
  onSave,
  onBusy,
  onEdit,
  onOpenRun,
}: Omit<Props, 'open' | 'onClose'> & { onBusy: (busy: boolean) => void }) {
  const people = useApi<Subscriber[] | { data: Subscriber[] }>('subscribers');
  const known = Array.isArray(people.data) ? people.data : (people.data?.data ?? []);
  const [mode, setMode] = useState<Mode>('simulate');
  const [chosen, setChosen] = useState<string>();
  const [payload, setPayload] = useState(() => pretty(samplePayload(workflow.payloadSchema)));
  const [outcome, setOutcome] = useState<Outcome>();
  const [busy, setBusy] = useState(false);
  const result = useRef<HTMLDivElement>(null);
  const person = chosen ?? known[0]?.subscriber_id ?? '';
  const wrong = objectProblem(payload);
  const shown =
    outcome && (outcome.mode === mode || outcome.mode === 'failed') ? outcome : undefined;
  useEffect(() => {
    if (outcome) result.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [outcome]);

  const run = async () => {
    setBusy(true);
    onBusy(true);
    setOutcome(undefined);
    const data = JSON.parse(payload) as Record<string, unknown>;
    try {
      if (mode === 'simulate')
        setOutcome({
          mode,
          simulation: await api<Simulation>(
            `platform/workflows/${encodeURIComponent(id)}/simulate`,
            'POST',
            { subscriber_id: person, payload: data },
          ),
        });
      else
        setOutcome({
          mode,
          accepted: await api<Accepted>(
            'events/trigger',
            'POST',
            { name: id, to: person, payload: data },
            crypto.randomUUID(),
          ),
        });
    } catch (error) {
      setOutcome({ mode: 'failed', error });
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };

  const options = [
    ...known.map((item) => ({
      value: item.subscriber_id,
      label: item.subscriber_id,
      hint: nameOf(item),
      keywords: nameOf(item),
    })),
    ...(person && !known.some((item) => item.subscriber_id === person)
      ? [{ value: person, label: person }]
      : []),
  ];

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
              icon={<Send size={16} aria-hidden="true" />}
              title="Send a test"
              description="Runs it for real. This person gets the messages."
            />
          </ChoiceCards>
          <Field label="Subscriber ID" help="The person this run is for.">
            <Combobox
              label="Subscribers"
              placeholder="Search or type an ID"
              options={options}
              value={person || null}
              loading={people.isPending}
              disabled={busy}
              createWord="Use"
              onCreate={setChosen}
              onValueChange={setChosen}
            />
          </Field>
          <div className={styles.payload}>
            <h3>Payload</h3>
            <JsonEditor value={payload} onChange={setPayload} readOnly={busy} height={180} />
          </div>
          <CodeSection name={id} to={person} payload={wrong ? {} : JSON.parse(payload)} />
          <div ref={result} className={styles.anchor}>
            {shown?.mode === 'failed' && (
              <Banner
                tone="red"
                title={
                  mode === 'simulate' ? 'The simulation did not run' : 'The trigger was refused'
                }
              >
                {isMissing(shown.error) && mode === 'send'
                  ? 'This workflow does not exist in this environment.'
                  : message(shown.error)}
              </Banner>
            )}
            {shown?.mode === 'simulate' && (
              <section className={styles.result} aria-label="Result">
                <h3>What would happen</h3>
                {!shown.simulation.active && (
                  <Banner tone="amber">
                    This workflow is off, so a real trigger is refused. Turn it on under Settings.
                  </Banner>
                )}
                {shown.simulation.steps.length ? (
                  <SimulatedSteps steps={shown.simulation.steps} onEdit={onEdit} />
                ) : (
                  <p className={styles.note}>This workflow has no steps yet.</p>
                )}
              </section>
            )}
            {shown?.mode === 'send' && (
              <StartedRun workflow={id} accepted={shown.accepted} onOpenRun={onOpenRun} />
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
          disabled={!person || dirty || Boolean(wrong)}
          onClick={() => void run()}
        >
          {mode === 'simulate' ? 'Simulate' : 'Run test'}
        </Button>
      </DrawerFooter>
    </>
  );
}

type Props = {
  open: boolean;
  id: string;
  workflow: Workflow;
  dirty: boolean;
  saving: boolean;
  invalid: boolean;
  onSave: () => void;
  onEdit: (stepId: string) => void;
  onOpenRun: (run: string) => void;
  onClose: () => void;
};

export function TestPanel({ open, onClose, ...test }: Props) {
  const [busy, setBusy] = useState(false);
  return (
    <Drawer open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DrawerContent>
        <DrawerHeader
          title="Test workflow"
          description="Tests always use the saved version."
          closeDisabled={busy}
        />
        <Test {...test} onBusy={setBusy} />
      </DrawerContent>
    </Drawer>
  );
}

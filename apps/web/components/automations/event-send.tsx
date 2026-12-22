'use client';

import { CircleCheck, Send } from 'lucide-react';
import { useState } from 'react';
import { api, pretty } from '../../lib/api';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { Spinner } from '../ds/spinner';
import { TextLink } from '../ds/text-link';
import { JsonEditor } from '../json-editor';
import { message } from '../sending-parts';
import { objectProblem } from '../workflows/json-problem';
import { ContactPicker, useContactChoice } from './contact-picker';
import styles from './events.module.css';
import { samplePayload, type KnownEvent, type Listener } from './events';
import type { Definition } from './sequence';
import { useStartedRun, type Arrived } from './started-run';

function StartedRun({ automation, arrived }: { automation: Listener; arrived: Arrived }) {
  const run = useStartedRun(automation.id, arrived);
  return (
    <li>
      <span>{automation.name}</span>
      {run ? (
        <TextLink href={`/automations/runs/${run.id}`} arrow>
          Follow the run
        </TextLink>
      ) : (
        <Spinner size={14} label={`Waiting for the run of ${automation.name}`} />
      )}
    </li>
  );
}

export function SendEvent({
  event: { name, definition, starts, continues },
  uses,
}: {
  event: KnownEvent;
  uses?: Definition;
}) {
  const choice = useContactChoice();
  const { person } = choice;
  const [data, setData] = useState(() => pretty(samplePayload(definition?.schema, uses)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [arrived, setArrived] = useState<Arrived & { email: string }>();
  const problem = objectProblem(data);
  const started = starts.filter(({ enabled }) => enabled);
  const send = async () => {
    if (!person) return;
    setBusy(true);
    setError(undefined);
    setArrived(undefined);
    const at = Date.now() - 5000;
    try {
      await api('platform/events/send', 'POST', {
        event: name,
        contact_id: person.id,
        payload: JSON.parse(data) as unknown,
      });
      setArrived({ contact: person.id, email: person.email, at });
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={styles.part} data-tour="automations-send">
      <h3>Send one now</h3>
      <p className={styles.note}>
        A real event for one contact. Every active automation that waits for it starts or goes on.
      </p>
      <ContactPicker choice={choice} disabled={busy} />
      <JsonEditor value={data} onChange={setData} readOnly={busy} height={132} />
      <Button
        variant="outline"
        loading={busy}
        disabled={!person || Boolean(problem)}
        leading={<Send size={16} aria-hidden="true" />}
        onClick={() => void send()}
      >
        Send this event
      </Button>
      {error !== undefined && (
        <Banner tone="red" title="The event was refused">
          {message(error)}
        </Banner>
      )}
      {arrived && (
        <>
          <Banner
            tone="sage"
            icon={<CircleCheck size={18} aria-hidden="true" />}
            title={`${name} arrived for ${arrived.email}`}
          >
            {started.length ? '' : 'No active automation starts with it. '}
            {continues.length > 0 && 'Runs that wait for it go on.'}
          </Banner>
          {started.length > 0 && (
            <ul className={styles.lines} aria-label="Runs it started">
              {started.map((automation) => (
                <StartedRun key={automation.id} automation={automation} arrived={arrived} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

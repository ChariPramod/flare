'use client';

import { pretty } from '../../lib/api';
import { momentText } from '../campaign-model';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { EventTimeline, TimelineEvent } from '../ds/event-timeline';
import type { DotTone } from '../ds/status-dot';
import { lockedEmail, WithCode } from '../sending-parts';
import { fixFor, reasonText, type StepError } from './run-text';
import styles from './simulated-steps.module.css';
import { kindName } from './steps';

type Content = Record<string, unknown>;
export type SimulatedStep = {
  id: string;
  name: string;
  type: string;
  status: string;
  reason: { code: string; message: string } | null;
  content: Content | null;
  error: StepError | null;
};
export type Simulation = {
  active: boolean;
  subscriber_id: string | null;
  locale: string;
  steps: SimulatedStep[];
};

const tones: Record<string, DotTone> = {
  would_send: 'sage',
  would_run: 'sage',
  would_wait: 'amber',
  skipped: 'faint',
  would_fail: 'red',
};

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const list = (value: unknown) =>
  Array.isArray(value) ? value.map(String).join(', ') : text(value);
const isObject = (value: unknown): value is Content =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function outcome({ status, reason, content, type }: SimulatedStep) {
  if (status === 'skipped') {
    const known =
      reason && reason.code !== 'preference' ? reasonText(reason.code) : reason?.message;
    return known ? `Skipped, because ${known.charAt(0).toLowerCase()}${known.slice(1)}` : 'Skipped';
  }
  if (status === 'would_fail') return 'Would fail';
  if (status === 'would_wait') {
    const until = text(content?.resumes_at);
    return until ? `Would wait until ${momentText(until)}` : 'Would wait';
  }
  if (status === 'would_send') {
    const to = list(content?.to ?? content?.recipients);
    return `Would be sent${to ? ` to ${to}` : type === 'in_app' ? ' to their inbox' : ''}`;
  }
  return type === 'throttle' ? 'Would let this run pass' : 'Would run';
}

function Message({ step: { type, content, name } }: { step: SimulatedStep }) {
  if (!content) return null;
  if (type === 'email')
    return (
      <div className={styles.message}>
        <p className={styles.from}>{text(content.from)}</p>
        <p className={styles.title}>{text(content.subject)}</p>
        <iframe
          title={`Email of ${name}`}
          sandbox=""
          referrerPolicy="no-referrer"
          className={styles.email}
          srcDoc={lockedEmail(text(content.html) || text(content.text))}
        />
      </div>
    );
  if (type === 'http_request')
    return (
      <CodeBlock
        language={`${text(content.method)} ${text(content.url)}`}
        code={pretty(content.body ?? {})}
      />
    );
  if (type === 'delay' || type === 'digest' || type === 'throttle') return null;
  const title = text(content.subject) || text(content.title);
  const action = isObject(content.primary_action) ? text(content.primary_action.label) : '';
  const extra = isObject(content.data) && Object.keys(content.data).length > 0;
  return (
    <div className={styles.message}>
      {title && <p className={styles.title}>{title}</p>}
      <p className={styles.text}>{text(content.body)}</p>
      {action && <span className={styles.button}>{action}</span>}
      {extra && <CodeBlock language="Data" code={pretty(content.data)} />}
    </div>
  );
}

export function SimulatedSteps({
  steps,
  say = outcome,
  onEdit,
}: {
  steps: SimulatedStep[];
  say?: (step: SimulatedStep) => string;
  onEdit?: (id: string) => void;
}) {
  return (
    <EventTimeline aria-label="What would happen">
      {steps.map((step) => {
        const fix = step.error && fixFor(step.error, step.name);
        return (
          <TimelineEvent
            key={step.id}
            tone={tones[step.status] ?? 'faint'}
            pending={step.status === 'skipped'}
            name={step.name}
            detail={
              <div className={styles.detail}>
                <span>
                  {kindName(step.type)} · {say(step)}
                </span>
                {step.error && (
                  <div className={styles.problem}>
                    <p>
                      <WithCode text={step.error.message} />
                    </p>
                    {(step.error.field || step.error.variable) && (
                      <dl className={styles.facts}>
                        <dt>Step</dt>
                        <dd>{step.id}</dd>
                        {step.error.field && (
                          <>
                            <dt>Field</dt>
                            <dd>{step.error.field}</dd>
                          </>
                        )}
                        {step.error.variable && (
                          <>
                            <dt>Value</dt>
                            <dd>{step.error.variable}</dd>
                          </>
                        )}
                      </dl>
                    )}
                    {fix && <p className={styles.fix}>{fix}</p>}
                    {onEdit && (
                      <Button size="sm" variant="outline" onClick={() => onEdit(step.id)}>
                        Edit this step
                      </Button>
                    )}
                  </div>
                )}
                <Message step={step} />
              </div>
            }
          />
        );
      })}
    </EventTimeline>
  );
}

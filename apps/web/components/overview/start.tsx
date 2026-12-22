'use client';
import { Check, Code2 } from 'lucide-react';
import { Button } from '../ds/button';
import { Card, CardHeader } from '../ds/card';
import { CodeCallout } from '../ds/code-callout';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from '../ds/dialog';
import { TextLink } from '../ds/text-link';
import { CodeSamples } from '../code-samples';
import { useSendSamples } from '../send-samples';
import styles from './cards.module.css';
import type { FirstStep } from './state';

const about = 'Put FLARE_API_KEY=<your key> in a file named .env next to it, then run it.';

export function FirstStepsCard({ steps }: { steps: FirstStep[] }) {
  const done = steps.filter((step) => step.done).length;
  const current = steps.findIndex((step) => !step.done);
  return (
    <Card
      role="region"
      aria-label="First steps"
      data-tour="overview-steps"
      className={styles.first}
    >
      <CardHeader
        title="First steps"
        description="Three steps to your first email from code."
        action={
          <span className={styles.progress}>
            {done} of {steps.length} done
          </span>
        }
      />
      <ol className={styles.steps}>
        {steps.map((step, index) => (
          <li key={step.title} data-done={step.done || undefined}>
            <span className={styles.mark} aria-hidden="true">
              {step.done ? <Check size={14} /> : index + 1}
            </span>
            <span className={styles.words}>
              <strong>
                {step.title}
                {step.done && <span className="visually-hidden"> (done)</span>}
              </strong>
              <span>{step.description}</span>
            </span>
            {!step.done && step.href && (
              <Button
                size="sm"
                variant={index === current ? 'primary' : 'outline'}
                href={step.href}
              >
                {step.action}
              </Button>
            )}
          </li>
        ))}
      </ol>
      {!steps[1]!.done && (
        <p className={styles.advice}>
          No domain yet? Switch the{' '}
          <TextLink href="/settings/sending">delivery mode to Capture</TextLink>: your code runs as
          usual, and every email lands in the <TextLink href="/test-inbox">test inbox</TextLink>{' '}
          instead of going out.
        </p>
      )}
    </Card>
  );
}

export function FirstRequest({ domain }: { domain?: string }) {
  const samples = useSendSamples(domain);
  return (
    <CodeCallout
      icon={<Code2 />}
      data-tour="overview-code"
      title="Send from your code"
      description={`${about} This page changes as soon as the email arrives.`}
      samples={samples}
      links={
        <>
          <TextLink href="/logs?live=1" arrow>
            Watch it arrive
          </TextLink>
          <TextLink href="/api-keys" arrow>
            API keys
          </TextLink>
        </>
      }
    />
  );
}

export function SendCode({
  domain,
  open,
  onOpenChange,
}: {
  domain?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const samples = useSendSamples(domain);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="wide">
        <DialogHeader title="Send from your code" description={about} />
        <DialogBody>
          <CodeSamples samples={samples} />
        </DialogBody>
        <DialogFooter>
          <TextLink href="/logs?live=1" arrow>
            Watch it arrive
          </TextLink>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

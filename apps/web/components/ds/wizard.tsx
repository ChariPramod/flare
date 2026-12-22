'use client';

import { ArrowRight } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Banner } from './banner';
import { Button } from './button';
import { FormErrorSummary, type FormError } from './form-error-summary';
import { SegmentedProgress } from './segmented-progress';
import { Stepper, StepPanel } from './stepper';
import { DrawnCheck } from './swap';
import { TextLink } from './text-link';
import styles from './wizard.module.css';

export type WizardView = { showErrors: boolean; goTo: (step: number) => void };

export type WizardStep = {
  label: string;
  summary?: string;
  title: ReactNode;
  description?: ReactNode;
  errors?: FormError[];
  continueLabel?: string;
  onContinue?: () => unknown;
  content: (view: WizardView) => ReactNode;
};

export type WizardProps = Omit<ComponentProps<'section'>, 'children'> & {
  label: string;
  steps: WizardStep[];
  done: ReactNode;
  placement?: 'top' | 'left';
  defaultStep?: number;
  defaultShowErrors?: boolean;
  headingLevel?: 2 | 3 | 4;
  note?: ReactNode;
  onCancel?: () => void;
};

export function Wizard({
  label,
  steps,
  done,
  placement = 'top',
  defaultStep = 0,
  defaultShowErrors = false,
  headingLevel = 2,
  note,
  onCancel,
  className = '',
  ...rest
}: WizardProps) {
  const [current, setCurrent] = useState(defaultStep);
  const [attempt, setAttempt] = useState(defaultShowErrors ? 1 : 0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const root = useRef<HTMLElement>(null);
  const moved = useRef(false);
  const id = useId();
  const Heading = `h${headingLevel}` as const;
  const finished = current >= steps.length;
  const step = steps[current];
  const errors = attempt > 0 ? (step?.errors ?? []) : [];

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const target = root.current!.querySelector<HTMLElement>(
      '[data-slot="step-body"]:not([inert]) [data-wizard-title]',
    );
    target?.focus({ preventScroll: true });
    const box = root.current!.getBoundingClientRect();
    if (box.top < 0) root.current!.scrollIntoView({ block: 'start' });
  }, [current]);

  const goTo = (next: number) => {
    if (busy) return;
    moved.current = true;
    setAttempt(0);
    setProblem('');
    setCurrent(next);
  };
  const next = async () => {
    if (!step || busy) return;
    if (step.errors?.length) return setAttempt(attempt + 1);
    setProblem('');
    if (step.onContinue) {
      setBusy(true);
      try {
        await step.onContinue();
      } catch (error) {
        setProblem(error instanceof Error ? error.message : String(error));
        return;
      } finally {
        setBusy(false);
      }
    }
    moved.current = true;
    setAttempt(0);
    setCurrent(current + 1);
  };

  return (
    <section
      aria-label={label}
      {...rest}
      ref={root}
      data-slot="wizard"
      data-placement={placement}
      data-done={finished || undefined}
      className={`${styles.root} ${className}`}
    >
      <div className={styles.layout}>
        <div className={styles.steps}>
          <Stepper
            label={`${label}, steps`}
            steps={steps.map(({ label: name, summary }) => ({ label: name, description: summary }))}
            current={current}
            invalid={errors.length > 0 || Boolean(problem)}
            orientation={placement === 'left' ? 'vertical' : 'responsive'}
            className={styles.stepper}
          />
          <SegmentedProgress
            label={finished ? 'Done' : `Step ${current + 1} of ${steps.length}: ${step!.label}`}
            done={current}
            total={steps.length}
            className={styles.short}
          />
        </div>
        <form
          noValidate
          aria-labelledby={finished ? undefined : `${id}-${current}`}
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            void next();
          }}
        >
          <StepPanel step={current} className={styles.panel}>
            {step ? (
              <>
                <div className={styles.heading}>
                  <Heading
                    id={`${id}-${current}`}
                    tabIndex={-1}
                    data-wizard-title=""
                    className={styles.title}
                  >
                    {step.title}
                  </Heading>
                  {step.description && <p className={styles.description}>{step.description}</p>}
                </div>
                <FormErrorSummary errors={errors} attempt={attempt} />
                <div className={styles.content}>
                  {step.content({ showErrors: attempt > 0, goTo })}
                </div>
              </>
            ) : (
              done
            )}
          </StepPanel>
          {step && (
            <>
              {problem && (
                <div className={styles.problem}>
                  <Banner tone="red">{problem}</Banner>
                </div>
              )}
              <div data-slot="wizard-footer" className={styles.footer}>
                {current > 0 ? (
                  <Button variant="ghost" disabled={busy} onClick={() => goTo(current - 1)}>
                    Back
                  </Button>
                ) : (
                  onCancel && (
                    <Button variant="ghost" disabled={busy} onClick={onCancel}>
                      Cancel
                    </Button>
                  )
                )}
                <div className={styles.note}>{note}</div>
                <Button
                  type="submit"
                  variant="primary"
                  loading={busy}
                  trailing={
                    step.continueLabel ? undefined : <ArrowRight size={16} aria-hidden="true" />
                  }
                >
                  {step.continueLabel ?? 'Continue'}
                </Button>
              </div>
            </>
          )}
        </form>
      </div>
    </section>
  );
}

export function ReviewList({ className = '', ...rest }: ComponentProps<'dl'>) {
  return <dl {...rest} data-slot="review-list" className={`${styles.review} ${className}`} />;
}

export function ReviewItem({
  label,
  detail,
  onEdit,
  className = '',
  children,
  ...rest
}: ComponentProps<'div'> & { label: string; detail?: ReactNode; onEdit?: () => void }) {
  return (
    <div {...rest} data-slot="review-item" className={`${styles.item} ${className}`}>
      <dt>{label}</dt>
      <dd className={styles.value}>
        {children}
        {detail && <span className={styles.detail}>{detail}</span>}
      </dd>
      {onEdit && (
        <dd className={styles.edit}>
          <TextLink variant="quiet" onClick={onEdit}>
            Edit<span className="visually-hidden"> {label.toLowerCase()}</span>
          </TextLink>
        </dd>
      )}
    </div>
  );
}

export function WizardDone({
  title,
  headingLevel = 2,
  actions,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<'div'>, 'title'> & {
  title: ReactNode;
  headingLevel?: 2 | 3 | 4;
  actions?: ReactNode;
}) {
  const Heading = `h${headingLevel}` as const;
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setDrawn(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div {...rest} data-slot="wizard-done" className={`${styles.done} ${className}`}>
      <span className={styles.mark} aria-hidden="true">
        <DrawnCheck drawn={drawn} />
      </span>
      <Heading tabIndex={-1} data-wizard-title="" className={styles.title}>
        {title}
      </Heading>
      {children && <div className={styles.description}>{children}</div>}
      {actions && <div className={styles.doneActions}>{actions}</div>}
    </div>
  );
}

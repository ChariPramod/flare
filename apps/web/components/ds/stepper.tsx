'use client';

import { Check } from 'lucide-react';
import { AnimatePresence, useIsPresent } from 'motion/react';
import * as m from 'motion/react-m';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { IconSwap, slowFactor, useMotionFeatures, useReducedMotion, useSlowMotion } from './motion';
import styles from './stepper.module.css';

export type StepItem = { label: string; description?: string };

export function Stepper({
  label,
  steps,
  current,
  invalid = false,
  orientation = 'responsive',
  className = '',
  ...rest
}: Omit<ComponentProps<'nav'>, 'children'> & {
  label: string;
  steps: StepItem[];
  current: number;
  invalid?: boolean;
  orientation?: 'responsive' | 'vertical';
}) {
  return (
    <nav
      data-slot="stepper"
      data-orientation={orientation}
      aria-label={label}
      {...rest}
      className={`${styles.root} ${className}`}
    >
      <ol className={styles.steps}>
        {steps.map((step, index) => {
          const state = index < current ? 'complete' : index === current ? 'current' : 'upcoming';
          return (
            <li
              key={step.label}
              data-slot="step"
              data-state={state}
              data-invalid={(invalid && state === 'current') || undefined}
              aria-current={state === 'current' ? 'step' : undefined}
              className={styles.step}
            >
              <span className={styles.dot} aria-hidden="true">
                <IconSwap
                  active={state === 'complete'}
                  icon={<span className={styles.number}>{index + 1}</span>}
                  activeIcon={<Check size={14} />}
                />
              </span>
              <span className={styles.text}>
                <span className={styles.label}>{step.label}</span>
                {state === 'complete' && <span className="visually-hidden">, done</span>}
                {invalid && state === 'current' && (
                  <span className="visually-hidden">, needs attention</span>
                )}
                {step.description !== undefined && (
                  <span className={styles.description}>{step.description}</span>
                )}
              </span>
              {index < steps.length - 1 && <span className={styles.line} aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

const seconds = { in: 0.25, out: 0.15 };
const ease: [number, number, number, number] = [0.23, 1, 0.32, 1];

function StepBody({ direction, children }: { direction: number; children: ReactNode }) {
  const present = useIsPresent();
  const factor = useSlowMotion() ? slowFactor : 1;
  const travel = useReducedMotion() ? 0 : 8;
  return (
    <m.div
      data-slot="step-body"
      className={styles.body}
      inert={!present}
      custom={direction}
      variants={{
        before: (towards: number) => ({ opacity: 0, x: travel * towards }),
        here: { opacity: 1, x: 0, transition: { duration: seconds.in * factor, ease } },
        after: (towards: number) => ({
          opacity: 0,
          x: -travel * towards,
          transition: { duration: seconds.out * factor, ease },
        }),
      }}
      initial="before"
      animate="here"
      exit="after"
    >
      {children}
    </m.div>
  );
}

export function StepPanel({
  step,
  className = '',
  children,
  ...rest
}: ComponentProps<'div'> & { step: number }) {
  useMotionFeatures();
  const [state, setState] = useState({ step, direction: 1 });
  if (step !== state.step) setState({ step, direction: step > state.step ? 1 : -1 });
  return (
    <div data-slot="step-panel" {...rest} className={`${styles.panel} ${className}`}>
      <AnimatePresence initial={false} custom={state.direction}>
        <StepBody key={step} direction={state.direction}>
          {children}
        </StepBody>
      </AnimatePresence>
    </div>
  );
}

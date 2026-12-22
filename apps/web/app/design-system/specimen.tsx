'use client';

import { RotateCcw } from 'lucide-react';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Button } from '../../components/ds/button';
import { prepareForcedStates } from './force-states';
import styles from './specimen.module.css';

export const specimenId = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

export function Specimen({
  title,
  description,
  motion,
  replay = false,
  layout = 'row',
  children,
}: {
  title: string;
  description: string;
  motion?: string;
  replay?: boolean;
  layout?: 'row' | 'block';
  children: ReactNode;
}) {
  const [run, setRun] = useState(0);
  const id = specimenId(title);
  return (
    <section className={styles.frame} id={id} aria-labelledby={`${id}-title`} data-specimen={title}>
      <header className={styles.heading}>
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
          <p>{description}</p>
        </div>
        {replay && (
          <Button
            variant="ghost"
            size="sm"
            leading={<RotateCcw size={16} aria-hidden="true" />}
            aria-label={`Replay ${title}`}
            onClick={() => setRun(run + 1)}
          >
            Replay
          </Button>
        )}
      </header>
      <div className={styles.stage} data-layout={layout}>
        <Fragment key={run}>{children}</Fragment>
      </div>
      {motion && <p className={styles.motion}>{motion}</p>}
    </section>
  );
}

export function State({
  label,
  force,
  children,
}: {
  label: string;
  force?: 'hover' | 'active' | 'focus-visible' | 'hover active';
  children: ReactNode;
}) {
  useEffect(() => {
    if (force) prepareForcedStates();
  }, [force]);
  return (
    <div className={styles.state}>
      <div className={styles.example} data-force={force}>
        {children}
      </div>
      <span className={styles.label}>{label}</span>
    </div>
  );
}

export function Coming({ children }: { children: ReactNode }) {
  return <p className={styles.coming}>{children}</p>;
}

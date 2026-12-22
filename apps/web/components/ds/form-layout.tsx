'use client';

import { useId, type ComponentProps, type ReactNode } from 'react';
import styles from './form-layout.module.css';

export function FormCard({ className = '', ...rest }: ComponentProps<'form'>) {
  return (
    <form noValidate {...rest} data-slot="form-card" className={`${styles.card} ${className}`} />
  );
}

type HeadingProps = {
  title: ReactNode;
  description?: ReactNode;
  headingLevel?: 2 | 3 | 4;
};

export function FormSection({
  title,
  description,
  headingLevel = 2,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<'section'>, 'title'> & HeadingProps) {
  const id = useId();
  const Heading = `h${headingLevel}` as const;
  return (
    <section
      aria-labelledby={id}
      {...rest}
      data-slot="form-section"
      className={`${styles.section} ${className}`}
    >
      <div className={styles.heading}>
        <Heading id={id} className={styles.title}>
          {title}
        </Heading>
        {description && <p className={styles.description}>{description}</p>}
      </div>
      <div className={styles.fields}>{children}</div>
    </section>
  );
}

export function FieldRow({ className = '', ...rest }: ComponentProps<'div'>) {
  return <div {...rest} data-slot="field-row" className={`${styles.pair} ${className}`} />;
}

export function SettingList({ className = '', ...rest }: ComponentProps<'div'>) {
  return <div {...rest} data-slot="setting-list" className={`${styles.settings} ${className}`} />;
}

export type SettingRowProps = Omit<ComponentProps<'div'>, 'children'> & {
  label: ReactNode;
  description?: ReactNode;
  children: ReactNode | ((names: { id: string; 'aria-describedby'?: string }) => ReactNode);
};

export function SettingRow({
  label,
  description,
  className = '',
  children,
  ...rest
}: SettingRowProps) {
  const id = useId();
  const describedBy = description ? `${id}-description` : undefined;
  const named = typeof children === 'function';
  return (
    <div {...rest} data-slot="setting-row" className={`${styles.setting} ${className}`}>
      <div className={styles.words}>
        {named ? (
          <label htmlFor={id} className={styles.label}>
            {label}
          </label>
        ) : (
          <p className={styles.label}>{label}</p>
        )}
        {description && (
          <p id={describedBy} className={styles.description}>
            {description}
          </p>
        )}
      </div>
      <div className={styles.control}>
        {named ? children({ id, 'aria-describedby': describedBy }) : children}
      </div>
    </div>
  );
}

export function DangerZone({
  title,
  description,
  headingLevel = 2,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<'section'>, 'title'> & HeadingProps) {
  const id = useId();
  const Heading = `h${headingLevel}` as const;
  return (
    <section
      aria-labelledby={id}
      {...rest}
      data-slot="danger-zone"
      className={`${styles.danger} ${className}`}
    >
      <div className={styles.dangerHeading}>
        <Heading id={id} className={styles.title}>
          {title}
        </Heading>
        {description && <p className={styles.description}>{description}</p>}
      </div>
      <div className={styles.dangerRows}>{children}</div>
    </section>
  );
}

export function FormFooter({
  note,
  className = '',
  children,
  ...rest
}: ComponentProps<'div'> & { note?: ReactNode }) {
  return (
    <div {...rest} data-slot="form-footer" className={`${styles.footer} ${className}`}>
      <div className={styles.note}>{note}</div>
      <div className={styles.buttons}>{children}</div>
    </div>
  );
}

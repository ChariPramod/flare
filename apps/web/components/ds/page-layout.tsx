import { useId, type ComponentProps, type ReactNode } from 'react';
import { Card, CardFooter, CardHeader } from './card';
import styles from './page-layout.module.css';
import { TextLink } from './text-link';

export function PageBody({
  width = 'wide',
  className = '',
  children,
  ...rest
}: ComponentProps<'div'> & { width?: 'wide' | 'form' }) {
  return (
    <div {...rest} data-slot="page-body" className={`${styles.page} ${className}`}>
      <div data-width={width} className={styles.content}>
        {children}
      </div>
    </div>
  );
}

export function StatRow({
  label,
  className = '',
  ...rest
}: ComponentProps<'div'> & { label: string }) {
  return (
    <div className={styles.statsBox}>
      <div
        role="group"
        aria-label={label}
        {...rest}
        data-slot="stat-row"
        className={`${styles.stats} ${className}`}
      />
    </div>
  );
}

export function PageColumns({
  aside,
  asideLabel,
  className = '',
  children,
  ...rest
}: ComponentProps<'div'> & { aside: ReactNode; asideLabel: string }) {
  return (
    <div {...rest} data-slot="page-columns" className={`${styles.columnsBox} ${className}`}>
      <div className={styles.columns}>
        <div className={styles.stack}>{children}</div>
        <aside aria-label={asideLabel} className={styles.stack}>
          {aside}
        </aside>
      </div>
    </div>
  );
}

export function PageSection({
  title,
  description,
  action,
  headingLevel = 2,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<'section'>, 'title'> & {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  headingLevel?: 2 | 3 | 4;
}) {
  const id = useId();
  const Heading = `h${headingLevel}` as const;
  return (
    <section
      aria-labelledby={id}
      {...rest}
      data-slot="page-section"
      className={`${styles.section} ${className}`}
    >
      <div className={styles.sectionHeading}>
        <div>
          <Heading id={id} className={styles.sectionTitle}>
            {title}
          </Heading>
          {description && <p className={styles.sectionDescription}>{description}</p>}
        </div>
        {action && <div className={styles.sectionAction}>{action}</div>}
      </div>
      {children}
    </section>
  );
}

export type SectionCardProps = Omit<ComponentProps<'div'>, 'title' | 'ref'> & {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  link?: { label: string; href: string };
  note?: ReactNode;
  flush?: boolean;
};

export function SectionCard({
  title,
  description,
  action,
  link,
  note,
  flush = false,
  className = '',
  children,
  ...rest
}: SectionCardProps) {
  return (
    <Card {...rest} className={`${styles.card} ${className}`}>
      <CardHeader title={title} description={description} action={action} />
      <div data-slot="section-card-body" data-flush={flush || undefined} className={styles.body}>
        {children}
      </div>
      {(link || note) && (
        <CardFooter className={styles.foot}>
          <span>{note}</span>
          {link && (
            <TextLink href={link.href} arrow>
              {link.label}
            </TextLink>
          )}
        </CardFooter>
      )}
    </Card>
  );
}

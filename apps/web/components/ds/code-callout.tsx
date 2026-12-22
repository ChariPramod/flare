'use client';

import type { ComponentProps, ReactNode } from 'react';
import { setCodeLanguage, useCodeLanguage } from '../../lib/code-language';
import { CodeBlock } from './code-block';
import styles from './code-callout.module.css';
import { Tab, TabPanel, Tabs, TabsList } from './tabs';

export type CodeSample = { name: string; code: string; language?: string };

export type CodeCalloutProps = Omit<ComponentProps<'section'>, 'title' | 'children'> & {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  samples: [CodeSample, ...CodeSample[]];
  links?: ReactNode;
  headingLevel?: 2 | 3 | 4;
};

export function CodeCallout({
  title,
  description,
  icon,
  samples,
  links,
  headingLevel = 3,
  className = '',
  ...rest
}: CodeCalloutProps) {
  const Heading = `h${headingLevel}` as const;
  const language = useCodeLanguage(samples.map(({ name }) => name));
  return (
    <section
      aria-label={title}
      {...rest}
      data-slot="code-callout"
      className={`${styles.root} ${className}`}
    >
      <div className={styles.layout}>
        <div className={styles.words}>
          {icon && (
            <span aria-hidden="true" className={styles.icon}>
              {icon}
            </span>
          )}
          <Heading className={styles.title}>{title}</Heading>
          {description && <p className={styles.description}>{description}</p>}
          {links && <div className={styles.links}>{links}</div>}
        </div>
        <Tabs
          variant="pill"
          value={language}
          onValueChange={setCodeLanguage}
          className={styles.samples}
        >
          <TabsList label="Language">
            {samples.map(({ name }) => (
              <Tab key={name} value={name}>
                {name}
              </Tab>
            ))}
          </TabsList>
          <div className={styles.panels}>
            {samples.map(({ name, code, language = name }) => (
              <TabPanel key={name} value={name} forceMount className={styles.panel}>
                <CodeBlock code={code} language={language} />
              </TabPanel>
            ))}
          </div>
        </Tabs>
      </div>
    </section>
  );
}

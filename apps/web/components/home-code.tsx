'use client';

import { useState } from 'react';
import { Card, CardHeader } from './ds/card';
import { CopyButton } from './ds/copy-button';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { TextLink } from './ds/text-link';
import styles from './home-code.module.css';
import { useSendSamples } from './send-samples';

const words = /^(import|from|const|new|await)$/;
const pieces = /("[^"]*"|'[^']*')|\b(import|from|const|new|await)\b(?!['"]?:)/g;

function Line({ text }: { text: string }) {
  const parts = text.split(pieces).filter(Boolean);
  return parts.map((part, index) => (
    <span
      key={index}
      data-part={/^["']/.test(part) ? 'string' : words.test(part) ? 'word' : undefined}
    >
      {part}
    </span>
  ));
}

export function SendFromCode({
  keys,
  domain,
  className = '',
}: {
  keys: boolean;
  domain?: string;
  className?: string;
}) {
  const [language, setLanguage] = useState('Node');
  const samples = useSendSamples(domain);
  return (
    <Card role="region" aria-label="Send from your code" className={`${styles.card} ${className}`}>
      <CardHeader
        title="Send from your code"
        className={styles.header}
        action={
          keys && (
            <TextLink href="/api-keys" arrow>
              API keys
            </TextLink>
          )
        }
      />
      <Tabs variant="pill" value={language} onValueChange={setLanguage} className={styles.well}>
        <div className={styles.bar}>
          <TabsList label="Language">
            {samples.map(({ name }) => (
              <Tab key={name} value={name}>
                {name}
              </Tab>
            ))}
          </TabsList>
          <CopyButton
            value={samples.find(({ name }) => name === language)!.code}
            label="Copy code"
            size="xs"
          />
        </div>
        {samples.map(({ name, code }) => (
          <TabPanel key={name} value={name} className={styles.panel}>
            <pre tabIndex={0} role="region" aria-label={`${name} code`} className={styles.code}>
              {code.split('\n').map((line, index) => (
                <code key={index}>
                  <Line text={line} />
                  {'\n'}
                </code>
              ))}
            </pre>
          </TabPanel>
        ))}
      </Tabs>
    </Card>
  );
}

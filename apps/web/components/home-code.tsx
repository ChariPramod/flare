'use client';

import { useState } from 'react';
import { Card, CardHeader } from './ds/card';
import { CopyButton } from './ds/copy-button';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { TextLink } from './ds/text-link';
import styles from './home-code.module.css';

const node = `import { FlareClient } from '@pareto-labs/flare-sdk';

const flare = new FlareClient({
  baseUrl: process.env.FLARE_API_URL,
  apiKey: process.env.FLARE_API_KEY,
  environmentId: process.env.FLARE_ENVIRONMENT_ID,
});

await flare.sendEmail({
  from: 'hello@yourcompany.com',
  to: 'reader@example.com',
  subject: 'Welcome',
  text: 'Good to have you here.',
}, 'welcome-1');`;

const curl = `curl "$FLARE_API_URL/v1/emails" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: $FLARE_ENVIRONMENT_ID" \\
  -H "Idempotency-Key: welcome-1" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "hello@yourcompany.com",
    "to": "reader@example.com",
    "subject": "Welcome",
    "text": "Good to have you here."
  }'`;

const python = `import os, requests

env = os.environ
requests.post(
    env["FLARE_API_URL"] + "/v1/emails",
    headers={
        "Authorization": "Bearer " + env["FLARE_API_KEY"],
        "X-Environment-Id": env["FLARE_ENVIRONMENT_ID"],
        "Idempotency-Key": "welcome-1",
    },
    json={
        "from": "hello@yourcompany.com",
        "to": "reader@example.com",
        "subject": "Welcome",
        "text": "Good to have you here.",
    },
)`;

const samples = { Node: node, cURL: curl, Python: python };
type Language = keyof typeof samples;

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

export function SendFromCode({ keys, className = '' }: { keys: boolean; className?: string }) {
  const [language, setLanguage] = useState<Language>('Node');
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
      <Tabs
        variant="pill"
        value={language}
        onValueChange={(value) => setLanguage(value as Language)}
        className={styles.well}
      >
        <div className={styles.bar}>
          <TabsList label="Language">
            {Object.keys(samples).map((name) => (
              <Tab key={name} value={name}>
                {name}
              </Tab>
            ))}
          </TabsList>
          <CopyButton value={samples[language]} label="Copy code" size="xs" />
        </div>
        {Object.entries(samples).map(([name, code]) => (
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

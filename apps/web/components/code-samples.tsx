'use client';

import { setCodeLanguage, useCodeLanguage } from '../lib/code-language';
import type { RequestSample } from '../lib/request-code';
import { CodeBlock } from './ds/code-block';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';

export function CodeSamples({
  samples,
  className,
}: {
  samples: [RequestSample, ...RequestSample[]];
  className?: string;
}) {
  const language = useCodeLanguage(samples.map(({ name }) => name));
  return (
    <Tabs variant="pill" value={language} onValueChange={setCodeLanguage} className={className}>
      <TabsList label="Language">
        {samples.map(({ name }) => (
          <Tab key={name} value={name}>
            {name}
          </Tab>
        ))}
      </TabsList>
      {samples.map((sample) => (
        <TabPanel key={sample.name} value={sample.name}>
          <CodeBlock code={sample.code} language={sample.language} />
        </TabPanel>
      ))}
    </Tabs>
  );
}

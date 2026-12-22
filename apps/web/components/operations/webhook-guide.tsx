'use client';
import { CodeSamples } from '../code-samples';
import { CodeBlock } from '../ds/code-block';
import { PageColumns, SectionCard } from '../ds/page-layout';
import { TextLink } from '../ds/text-link';
import styles from './operations.module.css';
import { listenCode, receiverPort, receiverSamples } from './receiver-code';

const rules = [
  ['Answer fast', 'Any 2xx within 15 seconds counts as received. Answer first, then do the work.'],
  [
    'Expect repeats',
    'The same event can arrive twice. It keeps its ID in the svix-id header, so skip an ID you know.',
  ],
  [
    'Failures come again',
    'After 5 seconds, 5 minutes, 30 minutes, then 2, 5, 10 and 10 hours. After that it counts as failed, and you can send it again from here.',
  ],
  [
    'Silence turns it off',
    'When every delivery fails for five days, Flare pauses the endpoint, tells you, and keeps what it missed.',
  ],
] as const;

export function ReceiveGuide() {
  return (
    <PageColumns
      asideLabel="What Flare expects"
      aside={
        <SectionCard title="What Flare expects" data-tour="webhooks-rules">
          <ul className={styles.rules}>
            {rules.map(([title, text]) => (
              <li key={title}>
                <strong>{title}</strong>
                <p>{text}</p>
              </li>
            ))}
          </ul>
        </SectionCard>
      }
    >
      <SectionCard
        title="Check that an event comes from Flare"
        description="Anyone can post to your address. The signature proves who did. This receiver runs as it is."
        data-tour="webhooks-verify"
      >
        <div className={styles.form}>
          <CodeSamples samples={receiverSamples} />
          <p className={styles.basis}>
            Put FLARE_WEBHOOK_SECRET=whsec_… in a file named .env next to it. Flare shows the secret
            when you add an endpoint. Lost it? Open the endpoint and rotate it: both secrets work
            for 24 hours. Check the body as it arrived, before anything parses it.
          </p>
        </div>
      </SectionCard>
      <SectionCard
        title="Receive events on your laptop"
        description="No public address needed. The command line tool passes live events of this environment on to your own machine."
        data-tour="webhooks-laptop"
      >
        <div className={styles.form}>
          <CodeBlock language="bash" code={listenCode} />
          <p className={styles.basis}>
            It prints its own signing secret: use that one in .env while you work. The receiver
            above listens on port {receiverPort}. For some events only, add{' '}
            <code>--events email.bounced</code>. The tool is part of the Flare source: build it with{' '}
            <code>cargo build --release -p flare-cli</code>. It signs in with an{' '}
            <TextLink href="/api-keys">API key</TextLink>.
          </p>
        </div>
      </SectionCard>
    </PageColumns>
  );
}

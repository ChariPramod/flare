'use client';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { useApi, type Session } from '../../lib/api';
import { useCodeLanguage } from '../../lib/code-language';
import { saveFile } from '../../lib/download';
import { requestCode } from '../../lib/request-code';
import { CodeSamples } from '../code-samples';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { formatNumber } from '../ds/motion';
import { SectionCard } from '../ds/page-layout';
import { Tab, TabPanel, Tabs, TabsList } from '../ds/tabs';
import { TextLink } from '../ds/text-link';
import { envFile, smtpSamples, type Sample } from './connect-samples';
import { environmentName, environmentOf } from './environment-name';
import { Fact } from './fact';
import { SettingsGate } from './settings-gate';
import styles from './settings-parts.module.css';
import { mayWrite, type ApiFacts, type EnvironmentSettings, type SmtpFacts } from './use-settings';

type Domain = { id: string; name: string; status: string; sending?: boolean };

const megabytes = (bytes: number) =>
  `${(bytes / 1024 / 1024).toLocaleString('en', { maximumFractionDigits: 1 })} MB`;

export function ConnectPart({ session }: { session: Session }) {
  return (
    <SettingsGate>{(settings) => <Connect session={session} settings={settings} />}</SettingsGate>
  );
}

function Connect({ session, settings }: { session: Session; settings: EnvironmentSettings }) {
  const domains = useApi<Domain[]>('domains');
  const { api, smtp } = settings;
  const domain = domains.data?.find(
    ({ status, sending }) => status === 'verified' && sending !== false,
  );
  const from = settings.default_from ?? `hello@${domain?.name ?? 'example.com'}`;
  const letter = { from, to: session.user.email };
  const environment = environmentOf(session);
  if (!api) return null;
  return (
    <>
      <Rest api={api} session={session} letter={letter} />
      <Smtp smtp={smtp} letter={letter} />
      <Signing />
      {environment && (
        <EnvFile
          name={environment.name}
          text={envFile({ environment, address: api.url, smtp, from })}
          canMakeKeys={mayWrite(session.principal.role)}
        />
      )}
    </>
  );
}

function Rest({
  api,
  session,
  letter,
}: {
  api: ApiFacts;
  session: Session;
  letter: { from: string; to: string };
}) {
  return (
    <SectionCard
      role="region"
      aria-label="REST API"
      title="REST API"
      description={`The key you send with decides the environment. A key of ${environmentName(session)} only sees ${environmentName(session)}.`}
      link={{ label: 'Try an endpoint in the API console', href: '/settings/console' }}
      data-tour="settings-api"
    >
      <div className={styles.stack}>
        <KeyValueList>
          <KeyValue label="Base URL" mono copy={api.url}>
            {api.url}
          </KeyValue>
          <KeyValue label="Header" mono copy="Authorization: Bearer $FLARE_API_KEY">
            Authorization: Bearer $FLARE_API_KEY
          </KeyValue>
          <Fact label="Requests">
            {formatNumber(api.requests_per_second)} a second for each key
            {api.burst > api.requests_per_second && `, ${formatNumber(api.burst)} in one go`}. A key
            can have its own limit.
          </Fact>
          <Fact label="Largest request">
            {megabytes(api.max_request_bytes)}
            {api.max_attachment_bytes &&
              api.max_email_bytes &&
              `. The attachments of one email may be ${megabytes(api.max_attachment_bytes)} together, and the finished email ${megabytes(api.max_email_bytes)}.`}
          </Fact>
          <Fact label="Send once">
            Add an Idempotency-Key header, up to 256 characters. The same key within 24 hours never
            sends twice.
          </Fact>
          {api.region && (
            <KeyValue label="Region" mono copy={api.region}>
              {api.region}
            </KeyValue>
          )}
          <Fact label="Reference">
            <TextLink external href={`${api.url}/reference`}>
              Every endpoint, with examples
            </TextLink>
          </Fact>
          <KeyValue label="OpenAPI" mono copy={`${api.url}/openapi.json`}>
            {api.url}/openapi.json
          </KeyValue>
        </KeyValueList>
        <CodeSamples
          samples={requestCode(
            {
              method: 'POST',
              path: '/emails',
              body: { ...letter, subject: 'First email from Flare', text: 'It works.' },
              idempotent: true,
            },
            api.url,
          )}
        />
      </div>
    </SectionCard>
  );
}

const encryption: Record<SmtpFacts['tls'], string> = {
  implicit: 'TLS from the first byte (also called SSL or SMTPS)',
  starttls: 'STARTTLS, required',
  none: 'None, because this server only listens on its own machine',
};

function Smtp({ smtp, letter }: { smtp: SmtpFacts | null; letter: { from: string; to: string } }) {
  if (!smtp)
    return (
      <SectionCard
        role="region"
        aria-label="SMTP"
        title="SMTP"
        description="This server does not accept email over SMTP. Whoever runs it switches it on with SUBMISSION_SMTP_PORT."
      />
    );
  return (
    <SectionCard
      role="region"
      aria-label="SMTP"
      title="SMTP"
      description="For a framework, a CMS or a tool that already knows how to send email. What arrives here follows the same rules as the API."
      link={{ label: 'Create an API key for it', href: '/api-keys?create=1' }}
      data-tour="settings-smtp"
    >
      <div className={styles.stack}>
        <KeyValueList>
          <KeyValue label="Host" mono copy={smtp.host}>
            {smtp.host}
          </KeyValue>
          <KeyValue label="Port" mono copy={String(smtp.port)}>
            {smtp.port}
          </KeyValue>
          <Fact label="Encryption">{encryption[smtp.tls]}</Fact>
          <KeyValue label="Username" mono copy={smtp.username}>
            {smtp.username}
          </KeyValue>
          <Fact label="Password">An API key that may send. It starts with fl_.</Fact>
          <Fact label="Limits">
            {smtp.max_recipients} recipients for each email
            {smtp.max_message_bytes && `, ${megabytes(smtp.max_message_bytes)} in all`}
          </Fact>
        </KeyValueList>
        <SmtpCode samples={smtpSamples(smtp, letter)} />
      </div>
    </SectionCard>
  );
}

function SmtpCode({ samples }: { samples: [Sample, ...Sample[]] }) {
  const usual = useCodeLanguage(samples.map(({ name }) => name));
  const [picked, setPicked] = useState<string>();
  return (
    <Tabs variant="pill" value={picked ?? usual} onValueChange={setPicked}>
      <TabsList label="Language or framework">
        {samples.map(({ name }) => (
          <Tab key={name} value={name}>
            {name}
          </Tab>
        ))}
      </TabsList>
      {samples.map(({ name, language, code }) => (
        <TabPanel key={name} value={name}>
          <CodeBlock code={code} language={language} />
        </TabPanel>
      ))}
    </Tabs>
  );
}

const Signing = () => (
  <SectionCard
    role="region"
    aria-label="Webhook signing"
    title="Webhook signing"
    description="Every webhook is signed, so your code can tell that it comes from Flare and was not changed."
    link={{ label: 'Open the webhooks', href: '/webhooks' }}
  >
    <KeyValueList>
      <Fact label="Method">
        HMAC with SHA-256 over the id, the time and the raw body, joined with dots
      </Fact>
      <KeyValue label="Headers" mono>
        svix-id, svix-timestamp, svix-signature
      </KeyValue>
      <Fact label="Secret">
        Each webhook has its own. You find it, and code that checks it, on the page of the webhook.
      </Fact>
    </KeyValueList>
  </SectionCard>
);

function EnvFile({
  name,
  text,
  canMakeKeys,
}: {
  name: string;
  text: string;
  canMakeKeys: boolean;
}) {
  return (
    <SectionCard
      role="region"
      aria-label="Environment file"
      title=".env file"
      description={`The addresses of ${name}, ready to use. Replace the placeholders with your own secrets, and keep the file out of git.`}
      action={
        <Button
          size="sm"
          variant="outline"
          leading={<Download size={16} aria-hidden="true" />}
          onClick={() =>
            saveFile(
              `flare-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.env`,
              new Blob([text], { type: 'application/octet-stream' }),
            )
          }
        >
          Download
        </Button>
      }
      link={canMakeKeys ? { label: 'Create an API key', href: '/api-keys?create=1' } : undefined}
      data-tour="settings-env"
    >
      <CodeBlock code={text.trimEnd()} language=".env" />
    </SectionCard>
  );
}

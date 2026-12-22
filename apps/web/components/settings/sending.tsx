'use client';
import { ArrowLeftRight } from 'lucide-react';
import { isMissing, useApi, type Session } from '../../lib/api';
import { suspensionReason, type SendingPolicy } from '../../lib/campaign-home';
import { modes } from '../delivery-mode';
import { StatusPill, type Tone } from '../ds/badge';
import { Banner } from '../ds/banner';
import { ChoiceCard, ChoiceCards } from '../ds/choice-card';
import { KeyValueList } from '../ds/key-value-list';
import { SectionCard } from '../ds/page-layout';
import { Progress } from '../ds/progress';
import { Skeleton } from '../ds/skeleton';
import { Field, Input } from '../ds/text-field';
import { TextLink } from '../ds/text-link';
import { ProblemBanner } from '../sending-parts';
import { environmentName } from './environment-name';
import { SettingForm } from './setting-form';
import { Fact } from './fact';
import { SettingsGate } from './settings-gate';
import styles from './settings-parts.module.css';
import { mayWrite, type EnvironmentSettings } from './use-settings';

type Domain = { id: string; name: string; status: string; sending?: boolean };
type Mode = keyof typeof modes;

const count = (value: number) => value.toLocaleString('en');
const written = (text: string | null) => text?.trim() || null;
const email = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const address = (text: string) => /<([^<>]+)>\s*$/.exec(text)?.[1]?.trim() ?? text.trim();
const wrongAddress = (text: string | null) =>
  text && !email.test(address(text))
    ? 'Write an address, such as hello@example.com or Acme <hello@example.com>.'
    : undefined;

export function SendingPart({ session }: { session: Session }) {
  const policy = useApi<SendingPolicy>('sending-policy', 30000);
  return (
    <>
      {policy.data?.state === 'suspended' && (
        <section aria-label="Sending is paused">
          <Banner tone="amber" title="Sending is paused">
            The hosting team paused sending for your workspace. Contact them to resume.
            {policy.data.suspension_reason && (
              <> Reason: {suspensionReason(policy.data.suspension_reason)}</>
            )}
          </Banner>
        </section>
      )}
      <SettingsGate>
        {(settings) => (
          <>
            <DeliveryMode session={session} settings={settings} />
            {settings.default_from !== undefined && (
              <DefaultSender session={session} settings={settings} />
            )}
          </>
        )}
      </SettingsGate>
      <Limits policy={policy.data} />
    </>
  );
}

type PartProps = { session: Session; settings: EnvironmentSettings };

function DeliveryMode({ session, settings }: PartProps) {
  return (
    <SettingForm
      id="delivery"
      title="Delivery mode"
      description={`Where emails from ${environmentName(session)} go. Other environments keep their own mode.`}
      status={
        <StatusPill tone={modes[settings.delivery_mode].tone}>
          {modes[settings.delivery_mode].label}
        </StatusPill>
      }
      saved={{ delivery_mode: settings.delivery_mode, redirect_to: settings.redirect_to }}
      locked={!mayWrite(session.principal.role)}
      done="Delivery mode changed"
      saveLabel="Save delivery mode"
      tour="settings-delivery"
      prepare={(value) => ({ ...value, redirect_to: written(value.redirect_to) })}
      check={({ delivery_mode: mode, redirect_to: to }) =>
        mode === 'redirect' && !to
          ? { redirect_to: 'Enter the address that gets every email.' }
          : mode === 'redirect' && !email.test(to!)
            ? { redirect_to: 'Enter one address, such as you@example.com.' }
            : {}
      }
      ask={({ delivery_mode: mode }) =>
        mode === settings.delivery_mode && mode !== 'redirect'
          ? undefined
          : {
              icon: <ArrowLeftRight size={18} aria-hidden="true" />,
              title: `Switch to ${modes[mode].label.toLowerCase()}?`,
              description: modes[mode].confirm,
              confirm: 'Confirm',
              danger: mode === 'live',
            }
      }
    >
      {({ value, set, errors, locked }) => (
        <>
          <ChoiceCards
            label="Delivery mode"
            value={value.delivery_mode}
            onValueChange={(mode) => set({ delivery_mode: mode as Mode })}
            disabled={locked}
          >
            {Object.entries(modes).map(([mode, { label, help }]) => (
              <ChoiceCard key={mode} value={mode} title={label} description={help} />
            ))}
          </ChoiceCards>
          {value.delivery_mode === 'redirect' && (
            <Field
              label="Send every email to"
              help="The subject and the content stay the same. Only the recipient changes."
              error={errors.redirect_to}
              className={styles.address}
            >
              <Input
                type="email"
                placeholder="you@yourcompany.com"
                value={value.redirect_to ?? ''}
                disabled={locked}
                onChange={(event) => set({ redirect_to: event.target.value })}
              />
            </Field>
          )}
          {value.delivery_mode === 'capture' && (
            <p className={styles.quiet}>
              Read what was captured in the <TextLink href="/test-inbox">test inbox</TextLink>.
            </p>
          )}
        </>
      )}
    </SettingForm>
  );
}

function DefaultSender({ session, settings }: PartProps) {
  const domains = useApi<Domain[]>('domains');
  const verified = (domains.data ?? []).filter(
    ({ status, sending }) => status === 'verified' && sending !== false,
  );
  return (
    <SettingForm
      id="default-sender"
      title="Default sender"
      description="Used when an email, sent with the API or over SMTP, does not say who it is from. An email with its own sender keeps it."
      saved={{ default_from: settings.default_from, default_reply_to: settings.default_reply_to }}
      locked={!mayWrite(session.principal.role)}
      done="Default sender saved"
      saveLabel="Save default sender"
      tour="settings-default-sender"
      prepare={(value) => ({
        default_from: written(value.default_from),
        default_reply_to: written(value.default_reply_to),
      })}
      check={({ default_from: from, default_reply_to: reply }) => ({
        ...(wrongAddress(from) && { default_from: wrongAddress(from) }),
        ...(wrongAddress(reply) && { default_reply_to: wrongAddress(reply) }),
      })}
    >
      {({ value, set, errors, locked }) => (
        <>
          <div className={styles.pair}>
            <Field
              label="From"
              help={
                verified.length
                  ? `On a verified domain: ${verified
                      .slice(0, 3)
                      .map(({ name }) => name)
                      .join(', ')}${verified.length > 3 ? ' or another one' : ''}.`
                  : 'The domain has to be verified first.'
              }
              error={errors.default_from}
            >
              <Input
                autoComplete="off"
                placeholder={`Acme <hello@${verified[0]?.name ?? 'example.com'}>`}
                value={value.default_from ?? ''}
                disabled={locked}
                onChange={(event) => set({ default_from: event.target.value })}
              />
            </Field>
            <Field
              label="Replies go to"
              help="Any address you read. Empty: replies go to the sender."
              error={errors.default_reply_to}
            >
              <Input
                autoComplete="off"
                placeholder="support@example.com"
                value={value.default_reply_to ?? ''}
                disabled={locked}
                onChange={(event) => set({ default_reply_to: event.target.value })}
              />
            </Field>
          </div>
          {domains.data && !verified.length && (
            <p className={styles.quiet}>
              No domain is verified here yet. <TextLink href="/domains">Add a domain</TextLink>
            </p>
          )}
        </>
      )}
    </SettingForm>
  );
}

type Usage = {
  emails: {
    daily: { limit: number; used: number };
    monthly: { sent: number };
    per_minute_limit: number;
  };
  rate_limit: { limit: number };
};
const states: Record<string, { tone: Tone; label: string; text: string }> = {
  approved: {
    tone: 'sage',
    label: 'Approved',
    text: 'Your workspace may send real email.',
  },
  pending_review: {
    tone: 'amber',
    label: 'Waiting for approval',
    text: 'The hosting team has to approve your workspace before campaigns can go out.',
  },
  suspended: {
    tone: 'red',
    label: 'Paused',
    text: 'Nothing is sent until the hosting team resumes your workspace.',
  },
};

function Limits({ policy }: { policy: SendingPolicy | undefined }) {
  const usage = useApi<Usage>('platform/usage', 30000);
  const state = policy && states[policy.state];
  if (isMissing(usage.error)) return null;
  return (
    <SectionCard
      role="region"
      aria-label="Limits"
      title="Limits"
      description="Set by whoever runs this server, for the whole workspace. Ask them for more."
      action={state && <StatusPill tone={state.tone}>{state.label}</StatusPill>}
      link={{ label: 'See what was sent', href: '/metrics' }}
      data-tour="settings-limits"
    >
      {usage.data ? (
        <div className={styles.stack}>
          <Progress
            label="Recipients in the last 24 hours"
            value={usage.data.emails.daily.used}
            max={usage.data.emails.daily.limit}
            tone="quota"
            labelled
          />
          <KeyValueList>
            {state && (
              <Fact label="Approval">
                {state.text}
                {policy.state === 'approved' &&
                  !policy.marketing_enabled &&
                  ' Campaigns are not approved yet.'}
              </Fact>
            )}
            <Fact label="A day">
              {count(usage.data.emails.daily.limit)} recipients, over the last 24 hours. After that,
              new emails are refused with 429 until older ones leave the count.
            </Fact>
            <Fact label="A minute">
              {count(usage.data.emails.per_minute_limit)} recipients. More than that waits its turn.
            </Fact>
            <Fact label="API requests">
              {count(usage.data.rate_limit.limit)} a second for you here. A key can have its own
              limit. Above it, the API answers 429 and says when to try again.
            </Fact>
            <Fact label="Sent this month">{count(usage.data.emails.monthly.sent)}</Fact>
          </KeyValueList>
        </div>
      ) : usage.error ? (
        <ProblemBanner
          title="The limits could not be loaded"
          error={usage.error}
          busy={usage.isFetching}
          onRetry={() => void usage.refetch()}
        />
      ) : (
        <Skeleton style={{ height: 160 }} />
      )}
    </SectionCard>
  );
}

'use client';
import { Trash2 } from 'lucide-react';
import type { Session } from '../../lib/api';
import { KeyValueList } from '../ds/key-value-list';
import { SectionCard } from '../ds/page-layout';
import { Switch } from '../ds/switch';
import { TextLink } from '../ds/text-link';
import { DaysSelect } from './days-select';
import {
  contentPresets,
  contentRule,
  contentWarnings,
  daysText,
  logPresets,
  logWarnings,
  maxContentDays,
} from './retention';
import { SettingForm, type Question } from './setting-form';
import { Fact } from './fact';
import { SettingsGate } from './settings-gate';
import { mayWrite, type EnvironmentSettings } from './use-settings';

type PartProps = { settings: EnvironmentSettings; locked: boolean };

const deleting = (title: string, warnings: string[]): Question | undefined =>
  warnings.length
    ? {
        icon: <Trash2 size={18} aria-hidden="true" />,
        title,
        description: `${warnings.join(' ')} This cannot be undone.`,
        confirm: 'Save and delete',
        danger: true,
      }
    : undefined;

export function PrivacyPart({ session }: { session: Session }) {
  const locked = !mayWrite(session.principal.role);
  return (
    <SettingsGate>
      {(settings) => (
        <>
          <Content settings={settings} locked={locked} />
          {settings.log_bodies !== undefined && <Logs settings={settings} locked={locked} />}
          <Kept settings={settings} />
        </>
      )}
    </SettingsGate>
  );
}

function Content({ settings, locked }: PartProps) {
  const saved = {
    store_content: settings.store_content,
    content_retention_days: settings.content_retention_days,
  };
  return (
    <SettingForm
      id="email-content"
      title="Email content"
      description="The HTML, the text, the attachments and the message as it was sent. You need it to read an email here or to send it again."
      saved={saved}
      locked={locked}
      done="Email content settings saved"
      tour="settings-content"
      ask={(next) => deleting('Delete email content?', contentWarnings(saved, next))}
    >
      {({ value, set, errors, locked: held }) => (
        <>
          <Switch
            label="Keep the content of emails"
            description="Switched off, content is deleted as soon as an email has left. The email itself, its recipient, its subject and what happened to it stay in the list."
            checked={value.store_content}
            disabled={held}
            error={errors.store_content}
            onCheckedChange={(on) => set({ store_content: on })}
          />
          <DaysSelect
            label={value.store_content ? 'Delete it after' : 'Delete content kept before after'}
            help="Counted from the day the email was created."
            neverLabel="Never"
            presets={contentPresets}
            max={maxContentDays}
            value={value.content_retention_days}
            error={errors.content_retention_days}
            disabled={held}
            onChange={(days) => set({ content_retention_days: days })}
          />
        </>
      )}
    </SettingForm>
  );
}

function Logs({ settings, locked }: PartProps) {
  const longest = settings.api.log_retention_days;
  const saved = {
    log_bodies: settings.log_bodies,
    log_retention_days: settings.log_retention_days,
  };
  return (
    <SettingForm
      id="request-logs"
      title="Request logs"
      description="Every API request, with its body and its answer. Email content, subjects, keys and passwords are never written to a log."
      saved={saved}
      locked={locked}
      done="Log settings saved"
      tour="settings-logs"
      ask={(next) => deleting('Keep less in the logs?', logWarnings(saved, next, longest))}
    >
      {({ value, set, errors, locked: held }) => (
        <>
          <Switch
            label="Keep the body of requests and answers"
            description="Switched off, a log still says who called what, when, and how it went."
            checked={value.log_bodies}
            disabled={held}
            error={errors.log_bodies}
            onCheckedChange={(on) => set({ log_bodies: on })}
          />
          <DaysSelect
            label="Delete logs after"
            help={`This server keeps logs for ${daysText(longest)} at most.`}
            neverLabel={`${daysText(longest)}, the most`}
            presets={logPresets.filter((days) => days < longest)}
            max={longest}
            value={value.log_retention_days}
            error={errors.log_retention_days}
            disabled={held}
            onChange={(days) => set({ log_retention_days: days })}
          />
        </>
      )}
    </SettingForm>
  );
}

function Kept({ settings }: { settings: EnvironmentSettings }) {
  const captured = settings.content_retention_days ?? 30;
  const logs = settings.log_retention_days ?? settings.api?.log_retention_days;
  return (
    <SectionCard
      role="region"
      aria-label="What is deleted, and when"
      title="What is deleted, and when"
      description="As it is set now in this environment. What is deleted cannot be brought back, by us either."
    >
      <KeyValueList>
        <Fact label="Email content">{contentRule(settings)}</Fact>
        <Fact label="Recipient, subject, status and events">
          Kept. Reports, contact history and suppressions are made from them.
        </Fact>
        <Fact label="Content in the test inbox">
          {settings.store_content
            ? `Deleted after ${daysText(captured)}.`
            : 'Deleted at once, like other content.'}
        </Fact>
        <Fact label="Received email">Kept. These settings do not touch it.</Fact>
        {logs !== undefined && (
          <Fact label="Request logs">
            Deleted after {daysText(logs)}
            {settings.log_bodies ? ', with their body.' : '. Bodies are not kept.'}
          </Fact>
        )}
        {settings.api && (
          <Fact label="Webhook deliveries">
            Deleted after {daysText(settings.api.log_retention_days)}, set by this server.
          </Fact>
        )}
        <Fact label="Audit log">
          Kept. <TextLink href="/settings/audit-log">Open it</TextLink>
        </Fact>
      </KeyValueList>
    </SectionCard>
  );
}

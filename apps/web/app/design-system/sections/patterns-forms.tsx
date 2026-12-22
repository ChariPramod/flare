'use client';

import { LogOut, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ActionButton } from '../../../components/ds/action-button';
import { Button } from '../../../components/ds/button';
import { FormErrorSummary, type FormError } from '../../../components/ds/form-error-summary';
import {
  DangerZone,
  FieldRow,
  FormCard,
  FormFooter,
  FormSection,
  SettingList,
  SettingRow,
} from '../../../components/ds/form-layout';
import { HoldButton } from '../../../components/ds/hold-button';
import { Select, SelectItem } from '../../../components/ds/select';
import { Switch } from '../../../components/ds/switch';
import { Field, Input } from '../../../components/ds/text-field';
import { Specimen } from '../specimen';
import { Example, Phone, Themes, pause } from './patterns-parts';
import styles from './patterns.module.css';

function ZoneSelect({ id }: { id?: string }) {
  return (
    <Select id={id} defaultValue="berlin">
      <SelectItem value="berlin">Berlin, UTC+1</SelectItem>
      <SelectItem value="london">London, UTC+0</SelectItem>
      <SelectItem value="lisbon">Lisbon, UTC+0</SelectItem>
      <SelectItem value="new-york">New York, UTC−5</SelectItem>
    </Select>
  );
}

function ProfileForm({ prefix }: { prefix: string }) {
  const [name, setName] = useState('');
  const [reply, setReply] = useState('hello@mail');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const ids = { name: `${prefix}-name`, reply: `${prefix}-reply` };
  const problems = {
    name: name.trim() ? undefined : 'Enter a workspace name.',
    reply: /^\S+@\S+\.\S+$/.test(reply)
      ? undefined
      : 'Enter a full address, like hello@mail.northwind.example.',
  };
  const errors = (['name', 'reply'] as const).flatMap<FormError>((key) =>
    problems[key] ? [{ id: ids[key], message: problems[key] }] : [],
  );
  const shown = attempt > 0;
  return (
    <FormCard
      aria-label="Workspace"
      onSubmit={async (event) => {
        event.preventDefault();
        setSaved(false);
        setAttempt(attempt + 1);
        if (errors.length || saving) return;
        setSaving(true);
        await pause(1000);
        setSaving(false);
        setSaved(true);
        setAttempt(0);
      }}
    >
      <FormErrorSummary errors={shown ? errors : []} attempt={attempt} className={styles.summary} />
      <FormSection
        headingLevel={3}
        title="Workspace"
        description="Shown to your team and at the bottom of every email."
      >
        <Field id={ids.name} label="Workspace name" error={shown && problems.name}>
          <Input
            value={name}
            placeholder="Northwind Studio"
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="Website" optional>
          <Input defaultValue="northwind.example" autoComplete="off" />
        </Field>
      </FormSection>
      <FormSection
        headingLevel={3}
        title="Sending"
        description="What people see next to your emails, and where their replies go."
      >
        <FieldRow>
          <Field label="Sender name">
            <Input defaultValue="Maya at Northwind" autoComplete="off" />
          </Field>
          <Field id={ids.reply} label="Reply address" error={shown && problems.reply}>
            <Input
              value={reply}
              autoComplete="off"
              onChange={(event) => setReply(event.target.value)}
            />
          </Field>
        </FieldRow>
        <Field label="Time zone" help="Schedules use this time.">
          <ZoneSelect />
        </Field>
      </FormSection>
      <FormFooter
        note={<span role="status">{saved ? 'Saved' : 'Changes apply to new emails.'}</span>}
      >
        <Button variant="ghost">Cancel</Button>
        <Button type="submit" variant="primary" loading={saving}>
          Save
        </Button>
      </FormFooter>
    </FormCard>
  );
}

function Settings() {
  return (
    <FormCard aria-label="Notifications">
      <FormSection
        headingLevel={3}
        title="Notifications"
        description="Sent to maya@northwind.example."
      >
        <SettingList>
          <SettingRow
            label="Weekly summary"
            description="Opens, clicks and new contacts, every Monday."
          >
            {(names) => <Switch {...names} defaultChecked />}
          </SettingRow>
          <SettingRow label="Bounce alerts" description="As soon as a campaign passes 2% bounces.">
            {(names) => <Switch {...names} />}
          </SettingRow>
          <SettingRow label="Time zone" description="For reports and schedules.">
            {({ id }) => <ZoneSelect id={id} />}
          </SettingRow>
          <SettingRow label="Password" description="Changed 12 Sep 2026.">
            <Button size="sm">Change password</Button>
          </SettingRow>
          <SettingRow label="Click tracking" description="Turned off for the whole workspace.">
            {(names) => <Switch {...names} disabled />}
          </SettingRow>
        </SettingList>
      </FormSection>
    </FormCard>
  );
}

function Danger() {
  return (
    <DangerZone
      headingLevel={3}
      title="Danger zone"
      description="These take effect at once, for everyone in the workspace."
    >
      <SettingRow label="Leave Northwind Studio" description="Leo Brandt becomes the owner.">
        <ActionButton
          icon={<LogOut size={16} />}
          label="Leave workspace"
          busyLabel="Leaving"
          doneLabel="Left"
          failedLabel="Not left. Try again"
          onAction={() => pause(900)}
        />
      </SettingRow>
      <SettingRow
        label="Delete this workspace"
        description="Removes 11,772 contacts, 7 campaigns and every API key. This cannot be undone."
      >
        <HoldButton
          variant="danger"
          icon={<Trash2 size={16} />}
          label="Hold to delete"
          busyLabel="Deleting"
          doneLabel="Deleted"
          onConfirm={() => pause(1200)}
        />
      </SettingRow>
    </DangerZone>
  );
}

export function FormSpecimens() {
  return (
    <>
      <Specimen
        title="Form sections"
        description="What a group of fields is about on the left, the fields on the right. Under 720 they stack. Press Save to see the errors collect at the top."
        motion="summary opens 200ms ease-panel · the footer stays at the bottom of the view while the form is taller"
        layout="block"
      >
        <Themes stacked>{(theme) => <ProfileForm prefix={`wide-${theme}`} />}</Themes>
      </Specimen>
      <Specimen
        title="Settings rows"
        description="One setting per row: what it is, what it does, and the control at the right edge."
        motion="switch 200ms spring-slide · rows do not move"
        layout="block"
      >
        <Themes stacked>{() => <Settings />}</Themes>
      </Specimen>
      <Specimen
        title="Danger zone"
        description="Always last on a page, always apart. What cannot be undone is held, not clicked."
        motion="hold 1000ms linear · let go 200ms ease-soft"
        layout="block"
      >
        <Themes stacked>{() => <Danger />}</Themes>
      </Specimen>
      <Specimen
        title="Forms on a phone"
        description="One column, labels over fields, the footer in reach of the thumb."
        layout="block"
      >
        <Themes>
          {(theme) => (
            <Example label={theme === 'dark' ? 'Sections and footer' : 'Settings and danger zone'}>
              <Phone>
                <div className={styles.phoneStack}>
                  {theme === 'dark' ? (
                    <ProfileForm prefix="phone" />
                  ) : (
                    <>
                      <Settings />
                      <Danger />
                    </>
                  )}
                </div>
              </Phone>
            </Example>
          )}
        </Themes>
      </Specimen>
    </>
  );
}

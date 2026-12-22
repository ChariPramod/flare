'use client';
import { ArrowRight, Braces, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAction, useApi, type Session } from '../../lib/api';
import { saveFile } from '../../lib/download';
import { requestCode } from '../../lib/request-code';
import { useApiAddress } from '../api-request';
import { CodeSamples } from '../code-samples';
import { useEditorDraft } from '../drafts';
import { Button } from '../ds/button';
import { CopyButton } from '../ds/copy-button';
import { ConfirmDialog } from '../ds/dialog';
import { SectionCard } from '../ds/page-layout';
import { Select, SelectItem } from '../ds/select';
import { JsonEditor } from '../json-editor';
import { ProblemBanner, ReadOnly } from '../sending-parts';
import {
  applyWarnings,
  checkSettings,
  differences,
  settingNames,
  settingsText,
  settingValue,
  type Difference,
} from './as-code-logic';
import { environmentName } from './environment-name';
import { SettingsGate } from './settings-gate';
import styles from './settings-parts.module.css';
import {
  mayWrite,
  viewerReason,
  type EnvironmentSettings,
  type WritableSettings,
} from './use-settings';

type Other = { id: string; name: string } & Partial<WritableSettings>;

export function AsCodePart({ session }: { session: Session }) {
  return (
    <SettingsGate>{(settings) => <AsCode session={session} settings={settings} />}</SettingsGate>
  );
}

function AsCode({ session, settings }: { session: Session; settings: EnvironmentSettings }) {
  const locked = !mayWrite(session.principal.role);
  const name = environmentName(session);
  const now = settingsText(settings);
  const draft = useEditorDraft('settings:code', now);
  const text = draft.value ?? now;
  const save = useAction<EnvironmentSettings>('platform/settings', 'PATCH', false, {
    successMessage: `Settings of ${name} changed`,
  });
  const address = useApiAddress();
  const [asking, setAsking] = useState(false);
  const checked = checkSettings(text, settings);
  const changes = checked.value ? differences(settings, checked.value) : [];
  const next = Object.fromEntries(changes.map(({ key, next: value }) => [key, value]));
  const warnings = checked.value ? applyWarnings(settings, next) : [];
  const write = (value: string) => {
    save.reset();
    draft.setValue(value);
  };
  const apply = async () => {
    const finish = draft.startSaving();
    try {
      const saved = await save.mutateAsync(next);
      draft.saved(text, settingsText(saved));
    } finally {
      finish();
    }
  };
  return (
    <>
      <SectionCard
        role="region"
        aria-label="Settings as JSON"
        title={`The settings of ${name}`}
        description="Change what you want. Settings you leave out stay as they are."
        data-tour="settings-code"
        action={
          <span className={styles.buttons}>
            <CopyButton value={text} label="Copy" labelled size="sm" />
            <Button
              size="sm"
              variant="outline"
              leading={<Download size={16} aria-hidden="true" />}
              onClick={() =>
                saveFile(
                  `flare-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`,
                  new Blob([`${text}\n`], { type: 'application/json' }),
                )
              }
            >
              Download
            </Button>
          </span>
        }
      >
        <div className={styles.form}>
          <JsonEditor
            height={Math.max(180, now.split('\n').length * 19 + 52)}
            readOnly={locked}
            value={text}
            onChange={write}
          />
          {checked.problems.length > 0 && text.trim() !== '' && (
            <ul className={styles.problems} aria-label="What to correct">
              {checked.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          )}
          {changes.length > 0 && <Differences rows={changes} now="Now" next="After" />}
          <ProblemBanner title="Nothing was changed" error={save.error} />
          <div className={styles.foot}>
            <div className={styles.note}>
              {locked ? (
                <ReadOnly>{viewerReason}</ReadOnly>
              ) : (
                <p className={styles.quiet}>
                  {checked.problems.length
                    ? 'Correct it before you apply it.'
                    : changes.length
                      ? 'Checked. Nothing changes until you apply it.'
                      : 'This is what is set now.'}
                </p>
              )}
            </div>
            {!locked && (
              <div className={styles.buttons}>
                {draft.dirty && (
                  <Button
                    variant="outline"
                    disabled={save.isPending}
                    onClick={() => {
                      save.reset();
                      draft.discard();
                    }}
                  >
                    Undo
                  </Button>
                )}
                <Button
                  variant={changes.length ? 'primary' : 'outline'}
                  disabled={!changes.length}
                  loading={save.isPending}
                  onClick={() => setAsking(true)}
                >
                  {changes.length === 1
                    ? 'Apply 1 change'
                    : changes.length
                      ? `Apply ${changes.length} changes`
                      : 'Apply'}
                </Button>
              </div>
            )}
          </div>
        </div>
      </SectionCard>
      <BringIn session={session} settings={settings} locked={locked} onBring={write} />
      <SectionCard
        role="region"
        aria-label="The same change as a request"
        title="The same change as a request"
        description="Run it from your deploy, so every environment is set the same way each time."
      >
        <CodeSamples
          samples={requestCode(
            {
              method: 'PATCH',
              path: '/settings',
              body: changes.length ? next : (JSON.parse(now) as unknown),
            },
            address,
          )}
        />
      </SectionCard>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<Braces size={18} aria-hidden="true" />}
        title={`Change ${changes.length === 1 ? '1 setting' : `${changes.length} settings`} of ${name}?`}
        description={
          warnings.length
            ? warnings.join(' ')
            : `${changes.map(({ key }) => settingNames[key]).join(', ')}. It works at once.`
        }
        confirmLabel="Apply"
        confirmVariant={warnings.length ? 'danger' : 'primary'}
        cancelLabel="Keep it as it is"
        onConfirm={apply}
      />
    </>
  );
}

function Differences({ rows, now, next }: { rows: Difference[]; now: string; next: string }) {
  return (
    <div className={styles.scroll} tabIndex={0} role="region" aria-label={`${now} and ${next}`}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">Setting</th>
            <th scope="col">{now}</th>
            <th scope="col">{next}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row">{settingNames[row.key]}</th>
              <td>{settingValue(row.now)}</td>
              <td>{settingValue(row.next)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BringIn({
  session,
  settings,
  locked,
  onBring,
}: {
  session: Session;
  settings: EnvironmentSettings;
  locked: boolean;
  onBring: (text: string) => void;
}) {
  const query = useApi<Other[]>('environments');
  const here = session.principal.environmentId;
  const others = (query.data ?? []).filter(({ id }) => id !== here);
  const [picked, setPicked] = useState<string>();
  const other = others.find(({ id }) => id === picked) ?? others[0];
  const shown = other?.store_content !== undefined;
  useEffect(() => {
    if (shown && location.hash === '#copy') document.getElementById('copy')?.scrollIntoView();
  }, [shown]);
  if (!other || !shown) return null;
  const rows = differences(
    settings,
    Object.fromEntries(
      Object.entries(other).filter(([key]) => key in settingNames),
    ) as Partial<WritableSettings>,
  );
  const name = environmentName(session);
  return (
    <SectionCard
      role="region"
      aria-label="Copy from another environment"
      title="Copy from another environment"
      description={`See what is different, then bring it into the editor above. ${other.name} itself does not change.`}
      id="copy"
      data-tour="settings-copy"
    >
      <div className={styles.form}>
        {others.length > 1 && (
          <Select aria-label="Environment to copy from" value={other.id} onValueChange={setPicked}>
            {others.map(({ id, name: label }) => (
              <SelectItem key={id} value={id}>
                {label}
              </SelectItem>
            ))}
          </Select>
        )}
        {rows.length ? (
          <Differences rows={rows} now={name} next={other.name} />
        ) : (
          <p className={styles.quiet}>
            {name} and {other.name} have the same settings.
          </p>
        )}
        {rows.length > 0 && !locked && (
          <div className={styles.foot}>
            <p className={`${styles.quiet} ${styles.note}`}>
              {rows.some(({ key }) => key === 'default_from') &&
                `A sender only works here when its domain is verified in ${name} too.`}
            </p>
            <Button
              variant="outline"
              trailing={<ArrowRight size={16} aria-hidden="true" />}
              onClick={() => {
                onBring(settingsText({ ...settings, ...other }));
                document.getElementById('settings-part')?.scrollIntoView({ block: 'start' });
              }}
            >
              Bring in from {other.name}
            </Button>
          </div>
        )}
      </div>
    </SectionCard>
  );
}

'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, useApi } from '../../lib/api';
import { FormDialog } from '../audience-parts';
import { Badge, StatusPill } from '../ds/badge';
import { Button, IconButton } from '../ds/button';
import { Card } from '../ds/card';
import { ConfirmDialog } from '../ds/dialog';
import { Dropzone } from '../ds/dropzone';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ds/menu';
import { NumberField } from '../ds/number-field';
import { PageHeader } from '../ds/page-header';
import { PageBody, PageSection } from '../ds/page-layout';
import { SkeletonCard, SkeletonSwap } from '../ds/skeleton';
import { Switch } from '../ds/switch';
import { Field, Input, PasswordInput } from '../ds/text-field';
import { toast } from '../ds/toast';
import { ProblemBanner, ReadOnly } from '../sending-parts';
import { isEmptyLogic, readRules, rulesText, writeRules, type Rules } from '../workflows/condition';
import { StepIcon } from '../workflows/step-icon';
import { kindName } from '../workflows/steps';
import styles from './integrations.module.css';
import { isComplete, OptionalCondition } from './optional-condition';
import {
  canLead,
  channelOrder,
  credentialsOf,
  needsOf,
  type Catalog,
  type Credential,
  type Integration,
  type Provider,
} from './providers';
import { slugOf, slugProblem } from './slug';

type Offer = { channel: string; provider: Provider };

function useReload() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ['api', 'integrations'] });
}

export function Integrations({ writable }: { writable: boolean }) {
  const query = useApi<{ data: Integration[] }>('integrations');
  const catalog = useApi<Catalog>('integrations/catalog');
  const reload = useReload();
  const [offer, setOffer] = useState<Offer>();
  const [chosen, setChosen] = useState<Integration>();
  const [task, setTask] = useState<'connect' | 'change' | 'remove'>();
  const rows = query.data?.data ?? [];
  const offers = channelOrder.flatMap((channel) =>
    (catalog.data?.channels[channel] ?? []).map((provider) => ({ channel, provider })),
  );
  const providerName = ({ channel, provider }: Integration) =>
    offers.find((item) => item.provider.id === provider)?.provider.name ??
    (channel === 'in_app' ? 'Flare Inbox' : provider);
  const ask = (next: 'change' | 'remove', row: Integration) => {
    setChosen(row);
    setTask(next);
  };
  const close = () => setTask(undefined);
  return (
    <PageBody>
      <PageHeader
        title="Integrations"
        description="The providers that carry your workflow messages, one or more for each channel."
      />
      {!writable && (
        <ReadOnly>
          You can see what is connected. Changing it needs the editor, admin or owner role.
        </ReadOnly>
      )}
      <PageSection
        title="Connected"
        description="For each message Flare takes the primary one first, then the lowest order number whose condition is true."
      >
        <ProblemBanner
          title="The integrations could not be loaded"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
        <SkeletonSwap
          loading={query.isPending}
          label="Loading integrations"
          skeleton={
            <div className={styles.cards}>
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
            </div>
          }
        >
          {query.data &&
            (rows.length ? (
              <ul aria-label="Connected integrations" className={styles.cards}>
                {rows
                  .toSorted(
                    (one, other) =>
                      channelOrder.indexOf(one.channel) - channelOrder.indexOf(other.channel),
                  )
                  .map((row) => (
                    <li key={row.id}>
                      <Connected
                        row={row}
                        provider={providerName(row)}
                        writable={writable}
                        ask={ask}
                      />
                    </li>
                  ))}
              </ul>
            ) : (
              <Card>
                <EmptyState picture={<EmptyPicture name="keys" />} title="Nothing is connected yet">
                  A step on a channel without a provider fails.
                  {writable && ' Pick one below for each channel you want to use.'}
                </EmptyState>
              </Card>
            ))}
        </SkeletonSwap>
      </PageSection>
      <PageSection
        title="Providers"
        description="Flare encrypts what you enter and never shows it again."
      >
        <ProblemBanner
          title="The providers could not be loaded"
          error={catalog.error}
          busy={catalog.isFetching}
          onRetry={() => void catalog.refetch()}
        />
        <SkeletonSwap
          loading={catalog.isPending}
          label="Loading providers"
          skeleton={
            <div className={styles.cards}>
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
            </div>
          }
        >
          {offers.length > 0 && (
            <ul aria-label="Providers" className={styles.cards}>
              {offers.map(({ channel, provider }) => {
                const taken = channel === 'in_app' && rows.some((row) => row.channel === 'in_app');
                return (
                  <li key={`${channel}/${provider.id}`}>
                    <Card className={styles.card}>
                      <div className={styles.head}>
                        <StepIcon type={channel} />
                        <div className={styles.words}>
                          <h3>{provider.name}</h3>
                          <span>{kindName(channel)}</span>
                        </div>
                      </div>
                      <p className={styles.text}>{needsOf(provider)}</p>
                      {taken ? (
                        <p className={styles.text}>Already connected.</p>
                      ) : (
                        writable && (
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Connect ${provider.name}`}
                            onClick={() => {
                              setOffer({ channel, provider });
                              setTask('connect');
                            }}
                          >
                            Connect
                          </Button>
                        )
                      )}
                    </Card>
                  </li>
                );
              })}
            </ul>
          )}
        </SkeletonSwap>
      </PageSection>
      {offer && (
        <Connect
          key={`${offer.channel}/${offer.provider.id}`}
          offer={offer}
          taken={rows}
          open={task === 'connect'}
          close={close}
        />
      )}
      {chosen && (
        <>
          <Change key={chosen.id} row={chosen} open={task === 'change'} close={close} />
          <ConfirmDialog
            open={task === 'remove'}
            onOpenChange={(open) => !open && close()}
            title={`Remove ${chosen.name}?`}
            description={`Flare forgets its credentials. ${kindName(chosen.channel)} steps then use another active integration of this channel, or fail if there is none.`}
            confirmLabel="Remove integration"
            onConfirm={async () => {
              await api(`integrations/${chosen.id}`, 'DELETE');
              await reload();
              toast.success(`${chosen.name} removed`);
            }}
          />
        </>
      )}
    </PageBody>
  );
}

function Connected({
  row,
  provider,
  writable,
  ask,
}: {
  row: Integration;
  provider: string;
  writable: boolean;
  ask: (task: 'change' | 'remove', row: Integration) => void;
}) {
  const rules = isEmptyLogic(row.conditions) ? null : readRules(row.conditions);
  return (
    <Card role="group" aria-label={row.name} className={styles.card}>
      <div className={styles.head}>
        <StepIcon type={row.channel} />
        <div className={styles.words}>
          <h3 title={row.name}>{row.name}</h3>
          <span>
            {kindName(row.channel)} · {provider}
          </span>
        </div>
        {writable && (
          <Menu>
            <MenuTrigger asChild>
              <IconButton size="sm" label={`More for ${row.name}`} className={styles.more}>
                <Ellipsis size={16} aria-hidden="true" />
              </IconButton>
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem icon={<Pencil />} onSelect={() => ask('change', row)}>
                Change
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={<Trash2 />} tone="danger" onSelect={() => ask('remove', row)}>
                Remove
              </MenuItem>
            </MenuContent>
          </Menu>
        )}
      </div>
      <div className={styles.marks}>
        <StatusPill tone={row.active ? 'sage' : 'neutral'}>
          {row.active ? 'Active' : 'Inactive'}
        </StatusPill>
        {row.is_primary && <Badge variant="outline">Primary</Badge>}
        {!row.is_primary && canLead(row.channel) && (
          <Badge variant="outline">Order {row.priority}</Badge>
        )}
      </div>
      {!isEmptyLogic(row.conditions) && (
        <p className={styles.text}>
          {rules ? `Only if ${rulesText(rules)}` : 'Has a custom condition'}
        </p>
      )}
      <code className={styles.code}>{row.identifier}</code>
    </Card>
  );
}

function CredentialField({
  credential,
  value,
  problem,
  onChange,
}: {
  credential: Credential;
  value: string;
  problem?: string;
  onChange: (value: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const { label, kind, optional, help, placeholder } = credential;
  const shared = {
    value,
    placeholder,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
  };
  return (
    <Field label={label} optional={optional} help={help} error={problem}>
      {kind === 'secret' ? (
        <PasswordInput autoComplete="new-password" {...shared} />
      ) : kind === 'file' ? (
        <Dropzone
          file={file}
          title="Drop the key file here"
          extensions={['.p8', '.pem']}
          maxBytes={20_000}
          onFileChange={(next) => {
            setFile(next);
            if (next) void next.text().then(onChange, () => onChange(''));
            else onChange('');
          }}
        />
      ) : (
        <Input autoComplete="off" spellCheck={false} {...shared} />
      )}
    </Field>
  );
}

function Connect({
  offer: { channel, provider },
  taken,
  open,
  close,
}: {
  offer: Offer;
  taken: Integration[];
  open: boolean;
  close: () => void;
}) {
  const reload = useReload();
  const fields = credentialsOf(channel, provider);
  const lead = canLead(channel);
  const leader = taken.find((row) => row.channel === channel && row.is_primary);
  const start = {
    name: provider.name,
    identifier: slugOf(provider.name),
    primary: lead && !leader,
    credentials: {} as Record<string, string>,
    rules: null as Rules | null,
    checked: false,
  };
  const [draft, setDraft] = useState(start);
  const change = (part: Partial<typeof start>) => setDraft((now) => ({ ...now, ...part }));
  const missing = fields.filter(
    ({ name, optional }) => !optional && !draft.credentials[name]?.trim(),
  );
  const badIdentifier =
    slugProblem(draft.identifier) ??
    (taken.some(({ identifier }) => identifier === draft.identifier)
      ? 'Another integration already has this identifier.'
      : undefined);
  return (
    <FormDialog
      open={open}
      onClose={() => {
        setDraft(start);
        close();
      }}
      title={`Connect ${provider.name}`}
      description={needsOf(provider)}
      submitLabel="Connect"
      submit={() => {
        change({ checked: true });
        if (!draft.name.trim() || badIdentifier || missing.length || !isComplete(draft.rules))
          return;
        return (async () => {
          await api('integrations', 'POST', {
            identifier: draft.identifier,
            name: draft.name.trim(),
            provider: provider.id,
            channel,
            credentials: Object.fromEntries(
              Object.entries(draft.credentials)
                .map(([name, value]) => [name, value.trim()])
                .filter(([, value]) => value),
            ),
            primary: draft.primary,
            ...(draft.rules && { conditions: writeRules(draft.rules) }),
          });
          await reload();
          toast.success(`${draft.name.trim()} connected`);
        })();
      }}
    >
      {fields.map((credential) => (
        <CredentialField
          key={credential.name}
          credential={credential}
          value={draft.credentials[credential.name] ?? ''}
          problem={
            draft.checked && missing.includes(credential)
              ? `Enter the ${credential.label.charAt(0).toLowerCase()}${credential.label.slice(1)}.`
              : undefined
          }
          onChange={(value) =>
            setDraft((now) => ({
              ...now,
              credentials: { ...now.credentials, [credential.name]: value },
            }))
          }
        />
      ))}
      <Field label="Name" error={draft.checked && !draft.name.trim() && 'Enter a name.'}>
        <Input
          autoComplete="off"
          maxLength={120}
          value={draft.name}
          onChange={(event) => {
            const name = event.target.value;
            change({
              name,
              ...(draft.identifier === slugOf(draft.name) && { identifier: slugOf(name) }),
            });
          }}
        />
      </Field>
      <Field label="Identifier" error={draft.checked && badIdentifier}>
        <Input
          mono
          autoComplete="off"
          spellCheck={false}
          value={draft.identifier}
          onChange={(event) => change({ identifier: event.target.value })}
        />
      </Field>
      {lead && (
        <Switch
          label="Use as primary"
          description={`Flare tries it first for ${kindName(channel)}.${leader ? ` It takes over from ${leader.name}.` : ''}`}
          checked={draft.primary}
          onCheckedChange={(primary) => change({ primary })}
        />
      )}
      {channel !== 'in_app' && (
        <OptionalCondition
          label="Only when a condition is true"
          description="Can’t change after you connect it."
          value={draft.rules}
          problem={
            draft.checked && !isComplete(draft.rules) ? 'Choose the value to check.' : undefined
          }
          onChange={(rules) => change({ rules })}
        />
      )}
    </FormDialog>
  );
}

function Change({ row, open, close }: { row: Integration; open: boolean; close: () => void }) {
  const reload = useReload();
  const lead = canLead(row.channel);
  const saved = { active: row.active, primary: row.is_primary, priority: row.priority };
  const [draft, setDraft] = useState(saved);
  const change = (part: Partial<typeof saved>) => setDraft((now) => ({ ...now, ...part }));
  const [seen, setSeen] = useState(row);
  if (row !== seen) {
    setSeen(row);
    setDraft(saved);
  }
  return (
    <FormDialog
      open={open}
      onClose={() => {
        close();
        setDraft(saved);
      }}
      title={`Change ${row.name}`}
      description="To use other credentials or another condition, connect the provider again and remove this one."
      submitLabel="Save changes"
      submit={async () => {
        await api(`integrations/${row.id}`, 'PUT', {
          ...draft,
          primary: draft.primary && draft.active,
        });
        await reload();
        toast.success(`${row.name} saved`);
      }}
    >
      <Switch
        label="Active"
        description="An inactive integration is never used."
        checked={draft.active}
        onCheckedChange={(active) => change({ active })}
      />
      {lead && (
        <Switch
          label="Primary"
          description={
            draft.active
              ? `Flare tries it first for ${kindName(row.channel)}.`
              : 'Only an active integration can be primary.'
          }
          checked={draft.primary && draft.active}
          disabled={!draft.active}
          onCheckedChange={(primary) => change({ primary })}
        />
      )}
      <Field
        label="Order"
        help="From 0 to 100. The lowest number is tried first after the primary."
      >
        <NumberField
          min={0}
          max={100}
          value={draft.priority}
          onValueChange={(priority) => change({ priority: priority ?? 0 })}
        />
      </Field>
    </FormDialog>
  );
}

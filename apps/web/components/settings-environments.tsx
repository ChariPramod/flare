'use client';
import { useState, type FormEvent } from 'react';
import { useAction, useApi } from '../lib/api';
import { StatusPill } from './ds/badge';
import { Button } from './ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { PageHeader } from './ds/page-header';
import { PageBody, SectionCard } from './ds/page-layout';
import { SkeletonCard, SkeletonSwap } from './ds/skeleton';
import { Field, Input, PasswordInput } from './ds/text-field';
import { message, ProblemBanner, ReadOnly } from './sending-parts';
import { focusFirstField } from './first-field';
import styles from './settings.module.css';

type Environment = {
  id: string;
  name: string;
  novu_configured: boolean;
  novu_application_id: string | null;
  bridge_url: string | null;
};

export function EnvironmentSettings({
  bridgeOnly,
  canManage,
}: {
  bridgeOnly: boolean;
  canManage: boolean;
}) {
  const query = useApi<Environment[]>('environments');
  const [chosen, setChosen] = useState<Environment>();
  const [open, setOpen] = useState(false);
  const failed = Boolean(query.error) && !query.data;
  return (
    <PageBody>
      <PageHeader
        title={bridgeOnly ? 'Bridge' : 'Environments'}
        description={
          bridgeOnly
            ? 'Connect externally managed workflow code to your environment.'
            : 'Keep development and production isolated. Publish only when you’re ready.'
        }
      />
      {!canManage && (
        <ReadOnly>
          You can read these settings. Changes need the editor, admin or owner role.
        </ReadOnly>
      )}
      {query.data && (
        <ProblemBanner
          title="Environments could not be refreshed"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      <SkeletonSwap
        loading={query.isPending}
        label="Loading environments"
        skeleton={
          <div className={styles.pair}>
            <SkeletonCard lines={3} />
            <SkeletonCard lines={3} />
          </div>
        }
      >
        {failed ? (
          <EmptyState
            kind="failure"
            picture={<EmptyPicture name="events" />}
            title="Environments could not be loaded"
            action={
              <Button
                size="sm"
                variant="outline"
                loading={query.isFetching}
                onClick={() => void query.refetch()}
              >
                Retry
              </Button>
            }
          >
            {message(query.error)}
          </EmptyState>
        ) : (
          <div className={styles.pair}>
            {query.data?.map((environment) => (
              <SectionCard
                key={environment.id}
                role="region"
                aria-label={environment.name}
                title={environment.name}
                action={
                  <StatusPill tone={environment.novu_configured ? 'sage' : 'amber'}>
                    {environment.novu_configured ? 'Engine configured' : 'Setup required'}
                  </StatusPill>
                }
              >
                <div className={styles.stack}>
                  <KeyValueList>
                    <KeyValue label="Environment ID" mono copy={environment.id}>
                      {environment.id}
                    </KeyValue>
                    <KeyValue
                      label="Application ID"
                      mono={Boolean(environment.novu_application_id)}
                      copy={environment.novu_application_id ?? undefined}
                    >
                      {environment.novu_application_id ?? 'Not configured'}
                    </KeyValue>
                    <KeyValue
                      label="Bridge URL"
                      mono={Boolean(environment.bridge_url)}
                      copy={environment.bridge_url ?? undefined}
                    >
                      {environment.bridge_url ?? 'Not configured'}
                    </KeyValue>
                  </KeyValueList>
                  {canManage && (
                    <div className={styles.buttons}>
                      <Button
                        variant="outline"
                        onClick={() => {
                          setChosen(environment);
                          setOpen(true);
                        }}
                      >
                        Configure {environment.name}
                      </Button>
                    </div>
                  )}
                </div>
              </SectionCard>
            ))}
          </div>
        )}
      </SkeletonSwap>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent onOpenAutoFocus={focusFirstField}>
          {chosen && <Configure environment={chosen} onDone={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </PageBody>
  );
}

function Configure({ environment, onDone }: { environment: Environment; onDone: () => void }) {
  const save = useAction(`environments/${environment.id}`, 'PATCH', false, {
    successMessage: `${environment.name} configured`,
  });
  const saved = {
    key: '',
    secret: '',
    application: environment.novu_application_id ?? '',
    bridge: environment.bridge_url ?? '',
  };
  const [draft, setDraft] = useState(saved);
  const set = (part: Partial<typeof saved>) => setDraft((now) => ({ ...now, ...part }));
  const body = {
    ...(draft.secret && { novu_webhook_secret: draft.secret }),
    ...(draft.key && { novu_api_key: draft.key }),
    ...(draft.application && { novu_application_id: draft.application }),
    ...(draft.bridge !== saved.bridge && { bridge_url: draft.bridge || null }),
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(body, { onSuccess: onDone });
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title={`Configure ${environment.name}`}
        description="Keys are encrypted and never shown again. Leave a key empty to keep the saved one."
        closeDisabled={save.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <Field label="Novu API key">
            <PasswordInput
              autoComplete="off"
              value={draft.key}
              placeholder={environment.novu_configured ? 'Saved' : 'Paste the environment’s key'}
              onChange={(event) => set({ key: event.target.value })}
            />
          </Field>
          <Field
            label="Novu webhook signing secret"
            optional
            help="Lets Flare check that callbacks really come from the engine."
          >
            <PasswordInput
              autoComplete="new-password"
              value={draft.secret}
              placeholder="whsec_…"
              onChange={(event) => set({ secret: event.target.value })}
            />
          </Field>
          <Field label="Novu application identifier">
            <Input
              mono
              autoComplete="off"
              value={draft.application}
              onChange={(event) => set({ application: event.target.value })}
            />
          </Field>
          <Field
            label="Bridge URL"
            optional
            help={
              saved.bridge && !draft.bridge
                ? 'Saving disconnects the bridge: workflows it runs stop getting their content.'
                : 'Where your own workflow code answers.'
            }
          >
            <Input
              mono
              type="url"
              autoComplete="off"
              value={draft.bridge}
              placeholder="https://bridge.example.com/api/novu"
              onChange={(event) => set({ bridge: event.target.value })}
            />
          </Field>
          <ProblemBanner title="The configuration was not saved" error={save.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={save.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={save.isPending}>
          Save configuration
        </Button>
      </DialogFooter>
    </form>
  );
}

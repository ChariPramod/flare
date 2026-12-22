'use client';
import { useState, type FormEvent } from 'react';
import { useAction, useApi } from '../lib/api';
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
import { Field, Input } from './ds/text-field';
import { message, ProblemBanner, ReadOnly } from './sending-parts';
import { focusFirstField } from './first-field';
import styles from './settings.module.css';

type Environment = {
  id: string;
  name: string;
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
            ? 'Where workflow code you host yourself answers.'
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
              >
                <div className={styles.stack}>
                  <KeyValueList>
                    <KeyValue label="Environment ID" mono copy={environment.id}>
                      {environment.id}
                    </KeyValue>
                    <KeyValue
                      label="Bridge URL"
                      mono={Boolean(environment.bridge_url)}
                      copy={environment.bridge_url ?? undefined}
                    >
                      {environment.bridge_url ?? 'None'}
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
  const saved = environment.bridge_url ?? '';
  const [bridge, setBridge] = useState(saved);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (bridge.trim() === saved) return onDone();
    save.mutate({ bridge_url: bridge.trim() || null }, { onSuccess: onDone });
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title={`Configure ${environment.name}`}
        description="Workflows you make in Flare run inside Flare and need no bridge."
        closeDisabled={save.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <Field
            label="Bridge URL"
            optional
            help={
              saved && !bridge
                ? 'Saving disconnects the bridge: workflows it runs stop getting their content.'
                : 'Where your own workflow code answers.'
            }
          >
            <Input
              mono
              type="url"
              autoComplete="off"
              value={bridge}
              placeholder="https://workflows.example.com/api/flare"
              onChange={(event) => setBridge(event.target.value)}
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

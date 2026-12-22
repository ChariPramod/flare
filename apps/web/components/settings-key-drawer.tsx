'use client';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, useAction, useApi, type Session } from '../lib/api';
import { momentText } from './campaign-model';
import { Badge } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { DrawerBody, DrawerFooter, DrawerHeader } from './ds/drawer';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { formatNumber } from './ds/motion';
import { Select, SelectItem } from './ds/select';
import { SkeletonSwap, SkeletonText } from './ds/skeleton';
import { Field, Input } from './ds/text-field';
import { TextLink } from './ds/text-link';
import { toast } from './ds/toast';
import { focusFirstField } from './first-field';
import { ProblemBanner, When } from './sending-parts';
import { AddressField, SaveKey } from './settings-key-create';
import {
  accessName,
  addressProblem,
  endName,
  endsSoon,
  overlaps,
  type ApiKey,
  type NewKey,
} from './settings-key-parts';
import styles from './settings.module.css';

type Usage = {
  days: number;
  last_used_at: string | null;
  last_used_ip: string | null;
  requests: number;
  errors: number;
  last_error: {
    log_id: string;
    created_at: string;
    method: string;
    endpoint: string;
    status: number;
    message: string | null;
  } | null;
};

export function KeyFace({
  item,
  domain,
  replacement,
  session,
  onClose,
}: {
  item: ApiKey;
  domain: string;
  replacement: ReactNode;
  session: Session;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [holding, setHolding] = useState(false);
  const [asking, setAsking] = useState(false);
  const active = item.status === 'active';
  return (
    <>
      <DrawerHeader title={item.name} description={`${item.prefix}…`} />
      <DrawerBody>
        <div className={styles.stack}>
          {active && endsSoon(item.expires_at, new Date()) && (
            <Banner tone="amber" title={`This key ends ${momentText(item.expires_at!)}`}>
              Applications that still use it are refused after that.
            </Banner>
          )}
          {active && <UsageFacts id={item.id} />}
          <KeyValueList>
            <KeyValue label="Access">
              <span className={styles.badges}>
                {accessName(item.permission)}
                {item.allow_publish && <Badge>Can publish</Badge>}
                {item.can_manage_keys && <Badge>Manages keys</Badge>}
              </span>
            </KeyValue>
            {item.permission === 'sending_access' && <KeyValue label="Domain">{domain}</KeyValue>}
            {active ? (
              <>
                <KeyValue label="Works from" mono={item.allowed_ips.length > 0}>
                  <span className={styles.value}>{item.allowed_ips.join(', ') || 'Anywhere'}</span>
                </KeyValue>
                <KeyValue label="Expires">
                  {item.expires_at ? <When at={item.expires_at} /> : 'Never'}
                </KeyValue>
              </>
            ) : (
              <LastUsed {...item} />
            )}
            <KeyValue label="Created">
              <When at={item.created_at} />
            </KeyValue>
            {!active && (
              <KeyValue label={endName(item.status)}>
                <When at={item.revoked_at} />
              </KeyValue>
            )}
            {replacement && <KeyValue label="Replaced by">{replacement}</KeyValue>}
          </KeyValueList>
        </div>
      </DrawerBody>
      {active && (
        <DrawerFooter>
          <Button variant="danger-outline" onClick={() => setAsking(true)}>
            Revoke
          </Button>
          <Button variant="outline" onClick={() => setEditing(true)}>
            Edit
          </Button>
          <Button variant="outline" onClick={() => setRotating(true)}>
            Rotate
          </Button>
        </DrawerFooter>
      )}
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent onOpenAutoFocus={focusFirstField}>
          <EditKey item={item} onDone={() => setEditing(false)} />
        </DialogContent>
      </Dialog>
      <Dialog
        open={rotating}
        onOpenChange={(open) => {
          setRotating(open);
          if (!open && holding) onClose();
        }}
      >
        <DialogContent
          onInteractOutside={(event) => {
            if (holding) event.preventDefault();
          }}
        >
          <RotateKey item={item} session={session} onHold={() => setHolding(true)} />
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<KeyRound size={18} aria-hidden="true" />}
        title={`Revoke “${item.name}”?`}
        description={
          <>
            Every application that uses this key ({item.prefix}…) is refused from its next request,
            and a revoked key cannot be brought back.{' '}
            {item.last_used_at
              ? `It was last used ${momentText(item.last_used_at)}.`
              : 'It has never been used.'}
          </>
        }
        confirmLabel="Revoke key"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await api(`platform/api-keys/${item.id}`, 'DELETE');
          toast.success('API key revoked');
          onClose();
          void client.invalidateQueries({
            queryKey: ['api'],
            predicate: ({ queryKey }) => !String(queryKey[1]).endsWith('/usage'),
          });
        }}
      />
    </>
  );
}

function LastUsed({
  last_used_at: at,
  last_used_ip: address,
}: {
  last_used_at: string | null;
  last_used_ip: string | null;
}) {
  return (
    <KeyValue label="Last used">
      {at ? (
        <>
          <When at={at} />
          {address && ` from ${address}`}
        </>
      ) : (
        'Never'
      )}
    </KeyValue>
  );
}

function UsageFacts({ id }: { id: string }) {
  const query = useApi<Usage>(`platform/api-keys/${id}/usage`);
  const usage = query.data;
  const failure = usage?.last_error;
  return (
    <section aria-label="Usage" className={styles.fields}>
      <SkeletonSwap
        loading={query.isPending}
        label="Loading the usage"
        skeleton={<SkeletonText lines={2} />}
      >
        <ProblemBanner
          title="The usage could not be loaded"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
        {usage && (
          <KeyValueList>
            <KeyValue label={`Requests, ${usage.days} days`}>
              {usage.requests
                ? `${formatNumber(usage.requests)} in total, ${usage.errors ? formatNumber(usage.errors) : 'none'} failed`
                : 'None yet'}
            </KeyValue>
            <LastUsed {...usage} />
            {failure && (
              <KeyValue label="Last failure">
                <span className={styles.value}>
                  <TextLink href={`/logs?log=${failure.log_id}`}>
                    {`${failure.status} on ${failure.method} ${failure.endpoint}`}
                  </TextLink>
                  <span className={styles.quiet}>
                    {failure.message ?? 'The reason was not kept.'} <When at={failure.created_at} />
                  </span>
                </span>
              </KeyValue>
            )}
          </KeyValueList>
        )}
      </SkeletonSwap>
    </section>
  );
}

function EditKey({ item, onDone }: { item: ApiKey; onDone: () => void }) {
  const save = useAction(`platform/api-keys/${item.id}`, 'PATCH', false, {
    successMessage: 'API key changed',
  });
  const [name, setName] = useState(item.name);
  const [problem, setProblem] = useState('');
  const [addresses, setAddresses] = useState(item.allowed_ips);
  const wrong = addresses.find((address) => addressProblem(address));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || wrong) return;
    if (!name.trim()) return setProblem('Name the application that uses this key.');
    save.mutate({ name: name.trim(), allowed_ips: addresses }, { onSuccess: onDone });
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title="Edit API key"
        description="A change of addresses counts from the next request."
        closeDisabled={save.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <Field label="Name" error={problem}>
            <Input
              autoComplete="off"
              maxLength={120}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setProblem('');
              }}
            />
          </Field>
          <AddressField
            values={addresses}
            onValuesChange={setAddresses}
            problem={wrong && `${wrong} is not valid. ${addressProblem(wrong)}`}
          />
          <ProblemBanner title="The key was not changed" error={save.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={save.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={save.isPending}>
          Save changes
        </Button>
      </DialogFooter>
    </form>
  );
}

function RotateKey({
  item,
  session,
  onHold,
}: {
  item: ApiKey;
  session: Session;
  onHold: () => void;
}) {
  const rotate = useAction<NewKey>(`platform/api-keys/${item.id}/rotate`, 'POST', false, {
    successMessage: false,
  });
  const [overlap, setOverlap] = useState('24h');
  if (rotate.data)
    return (
      <SaveKey
        created={rotate.data}
        title="Save your new API key"
        description={`It replaces “${item.name}”. This is the only time the full key is shown.`}
        session={session}
        onLeave={() => undefined}
      />
    );
  return (
    <form
      noValidate
      className={styles.dialogForm}
      onSubmit={(event) => {
        event.preventDefault();
        if (!rotate.isPending) rotate.mutate({ overlap }, { onSuccess: onHold });
      }}
    >
      <DialogHeader
        title={`Rotate “${item.name}”?`}
        description="You get a new key with the same access. The old one keeps working for a while, so nothing breaks while you replace it."
        closeDisabled={rotate.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <Field
            label="Keep the old key working for"
            help={
              overlap === '0s'
                ? 'Right if the key leaked. Applications that use it are refused at once.'
                : undefined
            }
          >
            <Select value={overlap} onValueChange={setOverlap}>
              {overlaps.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <ProblemBanner title="The key was not rotated" error={rotate.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={rotate.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={rotate.isPending}>
          Create new key
        </Button>
      </DialogFooter>
    </form>
  );
}

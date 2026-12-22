'use client';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, useAction, type Session } from '../lib/api';
import { momentText } from './campaign-model';
import { Connections } from './connections';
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
import { Field, Input } from './ds/text-field';
import { TextLink } from './ds/text-link';
import { toast } from './ds/toast';
import { focusFirstField } from './first-field';
import { ProblemBanner, When } from './sending-parts';
import { keyAdvice } from './settings-key-advice';
import { AddressField } from './settings-key-create';
import { accessName, addressProblem, endName, endsSoon, type ApiKey } from './settings-key-parts';
import { RotateKey } from './settings-key-rotate';
import { KeyCode, KeyUsage, useKeyUsage } from './settings-key-use';
import styles from './settings.module.css';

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
  const usage = useKeyUsage(item.id).data;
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
          {keyAdvice(item, new Date(), usage).map(({ id, label, text }) => (
            <Banner key={id} tone="amber" title={label}>
              {text}
            </Banner>
          ))}
          <KeyUsage item={item} />
          <KeyValueList>
            <KeyValue label="Access">
              <span className={styles.badges}>
                {accessName(item.permission)}
                {item.allow_publish && <Badge>Can publish</Badge>}
                {item.can_manage_keys && <Badge>Manages keys</Badge>}
              </span>
            </KeyValue>
            {item.permission === 'sending_access' && <KeyValue label="Domain">{domain}</KeyValue>}
            {active && (
              <>
                <KeyValue label="Works from" mono={item.allowed_ips.length > 0}>
                  <span className={styles.value}>{item.allowed_ips.join(', ') || 'Anywhere'}</span>
                </KeyValue>
                <KeyValue label="Expires">
                  {item.expires_at ? <When at={item.expires_at} /> : 'Never'}
                </KeyValue>
              </>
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
            <KeyValue label="History">
              <TextLink href={`/settings/audit-log?resource_id=${item.id}`}>
                Who changed it, and when
              </TextLink>
            </KeyValue>
          </KeyValueList>
          {active && <KeyCode item={item} session={session} />}
          <Connections kind="api-key" id={item.id} skip={['log']} />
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
          void client.invalidateQueries({ queryKey: ['api'] });
        }}
      />
    </>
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

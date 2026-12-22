'use client';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, type CSSProperties, type FormEvent } from 'react';
import { useAction, useApi } from '../../lib/api';
import { Banner } from '../ds/banner';
import { Button, IconButton } from '../ds/button';
import { Checkbox } from '../ds/checkbox';
import { CopyButton } from '../ds/copy-button';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '../ds/dialog';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { Select, SelectItem } from '../ds/select';
import { emailProblem } from '../ds/tags';
import { Field, Input } from '../ds/text-field';
import { ProblemBanner, Quiet } from '../sending-parts';
import { inboxPath, type InboxRow, type Listed } from './data';
import styles from './dialogs.module.css';
import { LabelDot } from './label-chip';
import { labelColors, nextColor, type AppliedLabel } from './labels';

type OpenProps = { open: boolean; onOpenChange: (open: boolean) => void };
type DomainRow = {
  id: string;
  name: string;
  status: string;
  capabilities?: { receiving?: string };
};

export function CreateInbox(props: OpenProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <CreateForm />
      </DialogContent>
    </Dialog>
  );
}

function CreateForm() {
  const router = useRouter();
  const domains = useApi<Listed<DomainRow>>('platform/domains?limit=100');
  const [picked, setPicked] = useState('');
  const [local, setLocal] = useState('support');
  const [name, setName] = useState('');
  const [sender, setSender] = useState('');
  const [forwarding, setForwarding] = useState(false);
  const [problem, setProblem] = useState('');
  const create = useAction<{ id: string }>('platform/inboxes', 'POST', false, {
    successMessage: 'Inbox created',
  });
  const rows = domains.data?.data ?? [];
  const domain = rows.find((row) => row.name === picked) ?? rows[0];
  const elsewhere = domain?.capabilities?.receiving === 'disabled';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!domain || create.isPending) return;
    const address = `${local.trim()}@${domain.name}`;
    const found = emailProblem(address);
    setProblem(found ? `${found}.` : '');
    if (found) return;
    create.mutate(
      {
        email_address: address,
        ...(name.trim() && { name: name.trim() }),
        ...(sender.trim() && { from_name: sender.trim() }),
        ...(elsewhere && forwarding && { forwarding: true }),
      },
      { onSuccess: ({ id }) => router.push(`/inboxes/${id}`) },
    );
  };
  return (
    <form noValidate className={styles.form} onSubmit={submit}>
      <DialogHeader
        title="New inbox"
        description="Mail to this address arrives in Flare, and answers go out from it."
        closeDisabled={create.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          {domains.data && !rows.length && (
            <Banner
              tone="amber"
              title="You have no domain yet"
              action={
                <Button size="sm" variant="outline" href="/domains">
                  Open domains
                </Button>
              }
            >
              An inbox lives on a domain you own. Add one first.
            </Banner>
          )}
          <ProblemBanner
            title="Your domains could not be loaded"
            error={domains.error}
            busy={domains.isFetching}
            onRetry={() => void domains.refetch()}
          />
          <div className={styles.address}>
            <Field label="Address" error={problem}>
              <Input
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={local}
                onChange={(event) => setLocal(event.target.value)}
              />
            </Field>
            <Field label="Domain">
              <Select
                value={domain?.name ?? ''}
                disabled={!rows.length}
                placeholder="No domain"
                onValueChange={setPicked}
              >
                {rows.map((row) => (
                  <SelectItem key={row.id} value={row.name}>
                    {`@${row.name}`}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Name" optional help="What your team calls it. The address, if left empty.">
            <Input
              value={name}
              placeholder="Support"
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label="Sender name" optional help="What people see next to the address.">
            <Input
              value={sender}
              placeholder="Northwind Support"
              maxLength={100}
              onChange={(event) => setSender(event.target.value)}
            />
          </Field>
          {domain && elsewhere && (
            <Banner
              tone="blue"
              title={`${domain.name} does not receive mail in Flare`}
              action={
                <Button size="sm" variant="outline" href={`/domains/${domain.id}#settings`}>
                  Open the domain
                </Button>
              }
            >
              Turn on receiving for the domain, or keep its mail where it is now and forward this
              one address to Flare.
            </Banner>
          )}
          {elsewhere && (
            <Checkbox
              label="Keep the mail where it is and forward it"
              description="For Google Workspace, Microsoft 365 and the like. Flare gives you an address; set your mail provider to forward this inbox to it."
              checked={forwarding}
              onCheckedChange={(next) => setForwarding(next === true)}
            />
          )}
          <ProblemBanner title="The inbox was not created" error={create.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={create.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" disabled={!domain} loading={create.isPending}>
          Create inbox
        </Button>
      </DialogFooter>
    </form>
  );
}

export function EditInbox({
  inbox,
  ...props
}: OpenProps & { inbox: InboxRow & { receiving_address?: string | null } }) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <EditForm inbox={inbox} done={() => props.onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function EditForm({
  inbox,
  done,
}: {
  inbox: InboxRow & { receiving_address?: string | null };
  done: () => void;
}) {
  const [name, setName] = useState(inbox.name);
  const [sender, setSender] = useState(inbox.from_name ?? '');
  const save = useAction(inboxPath(inbox.id), 'PATCH', false, { successMessage: 'Inbox saved' });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || save.isPending) return;
    save.mutate({ name: name.trim(), from_name: sender.trim() || null }, { onSuccess: done });
  };
  return (
    <form noValidate className={styles.form} onSubmit={submit}>
      <DialogHeader title="Edit inbox" closeDisabled={save.isPending} />
      <DialogBody>
        <div className={styles.fields}>
          <Field label="Name" help="What your team calls it.">
            <Input value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label="Sender name" optional help="What people see next to the address.">
            <Input
              value={sender}
              maxLength={100}
              onChange={(event) => setSender(event.target.value)}
            />
          </Field>
          <KeyValueList>
            <KeyValue label="Address" copy={inbox.email_address}>
              {inbox.email_address}
            </KeyValue>
            {inbox.receiving_address && (
              <KeyValue label="Forward mail to" copy={inbox.receiving_address}>
                {inbox.receiving_address}
              </KeyValue>
            )}
          </KeyValueList>
          <Quiet>The address cannot change. Create another inbox for another address.</Quiet>
          <ProblemBanner title="The inbox was not saved" error={save.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={save.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" disabled={!name.trim()} loading={save.isPending}>
          Save inbox
        </Button>
      </DialogFooter>
    </form>
  );
}

export function DeleteInbox({
  inbox,
  onDeleted,
  ...props
}: OpenProps & { inbox: InboxRow; onDeleted?: () => void }) {
  const remove = useAction(inboxPath(inbox.id), 'DELETE', false, {
    successMessage: 'Inbox deleted',
  });
  return (
    <ConfirmDialog
      {...props}
      title={`Delete ${inbox.name}?`}
      description={`Every conversation, draft and label in it is deleted for good. New mail to ${inbox.email_address} no longer arrives here.`}
      confirmLabel="Hold to delete"
      hold={{ busyLabel: 'Deleting', doneLabel: 'Deleted' }}
      onConfirm={async () => {
        await remove.mutateAsync(undefined);
        onDeleted?.();
      }}
    />
  );
}

export function ForwardingSteps({ from, to }: { from: string; to: string }) {
  return (
    <KeyValueList>
      <KeyValue label="Forward from">{from}</KeyValue>
      <KeyValue label="Forward to">
        <span className={styles.pair}>
          {to}
          <CopyButton value={to} label="Copy the forwarding address" size="xs" />
        </span>
      </KeyValue>
    </KeyValueList>
  );
}

export function LabelsDialog({
  inbox,
  labels,
  writable,
  ...props
}: OpenProps & { inbox: string; labels: AppliedLabel[]; writable: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<AppliedLabel | null>(null);
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        setEditing(null);
        props.onOpenChange(open);
      }}
    >
      <DialogContent>
        <DialogHeader
          title="Labels"
          description="Sort conversations your way. A label belongs to this inbox only."
        />
        <DialogBody>
          <div className={styles.fields}>
            {labels.length > 0 && (
              <ul className={styles.labels}>
                {labels.map((label) =>
                  editing === label.id ? (
                    <li key={label.id}>
                      <LabelForm
                        inbox={inbox}
                        label={label}
                        color={label.color}
                        done={() => setEditing(null)}
                      />
                    </li>
                  ) : (
                    <li key={label.id} className={styles.label}>
                      <LabelDot color={label.color} />
                      <span title={label.name}>{label.name}</span>
                      {writable && (
                        <>
                          <IconButton
                            label={`Edit ${label.name}`}
                            size="sm"
                            onClick={() => setEditing(label.id)}
                          >
                            <Pencil size={16} aria-hidden="true" />
                          </IconButton>
                          <IconButton
                            label={`Delete ${label.name}`}
                            size="sm"
                            onClick={() => setRemoving(label)}
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </IconButton>
                        </>
                      )}
                    </li>
                  ),
                )}
              </ul>
            )}
            {!labels.length && editing !== 'new' && (
              <Quiet>No label yet. Try “Urgent” or “Refund”.</Quiet>
            )}
            {writable &&
              (editing === 'new' ? (
                <LabelForm inbox={inbox} color={nextColor(labels)} done={() => setEditing(null)} />
              ) : (
                <div>
                  <Button
                    size="sm"
                    variant="dashed"
                    leading={<Plus size={16} aria-hidden="true" />}
                    onClick={() => setEditing('new')}
                  >
                    New label
                  </Button>
                </div>
              ))}
          </div>
        </DialogBody>
        {removing && <DeleteLabel inbox={inbox} label={removing} done={() => setRemoving(null)} />}
      </DialogContent>
    </Dialog>
  );
}

function DeleteLabel({
  inbox,
  label,
  done,
}: {
  inbox: string;
  label: AppliedLabel;
  done: () => void;
}) {
  const remove = useAction(`${inboxPath(inbox)}/labels/${label.id}`, 'DELETE', false, {
    successMessage: 'Label deleted',
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && done()}
      title={`Delete ${label.name}?`}
      description="It is taken off every conversation that has it. The conversations stay."
      confirmLabel="Delete label"
      onConfirm={() => remove.mutateAsync(undefined).then(() => undefined)}
    />
  );
}

export function LabelForm({
  inbox,
  label,
  color: first,
  done,
}: {
  inbox: string;
  label?: AppliedLabel;
  color: string;
  done: (id?: string) => void;
}) {
  const [name, setName] = useState(label?.name ?? '');
  const [color, setColor] = useState(first.toUpperCase());
  const known = labelColors.some(([, value]) => value === color);
  const palette = known ? labelColors : [...labelColors, ['Current', color] as [string, string]];
  const save = useAction<{ id: string }>(
    `${inboxPath(inbox)}/labels${label ? `/${label.id}` : ''}`,
    label ? 'PATCH' : 'POST',
    false,
    { successMessage: label ? 'Label saved' : 'Label created' },
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!name.trim() || save.isPending) return;
    save.mutate({ name: name.trim(), color }, { onSuccess: ({ id }) => done(id) });
  };
  return (
    <form noValidate className={styles.editing} onSubmit={submit}>
      <Input
        autoFocus
        tone="surface"
        size="sm"
        aria-label="Label name"
        placeholder="Label name"
        maxLength={64}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <div className={styles.editingEnd}>
        <div role="radiogroup" aria-label="Colour" className={styles.swatches}>
          {palette.map(([title, value]) => (
            <label
              key={value}
              title={title}
              className={styles.swatch}
              style={{ '--label-color': value } as CSSProperties}
            >
              <input
                type="radio"
                name="label-color"
                aria-label={title}
                checked={color === value}
                onChange={() => setColor(value)}
              />
              <span />
            </label>
          ))}
        </div>
        <div className={styles.pair}>
          <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => done()}>
            Cancel
          </Button>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={!name.trim()}
            loading={save.isPending}
          >
            Save
          </Button>
        </div>
      </div>
      <ProblemBanner title="The label was not saved" error={save.error} />
    </form>
  );
}

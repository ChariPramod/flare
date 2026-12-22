'use client';
import { useState, type FormEvent } from 'react';
import { useAction } from '../../lib/api';
import { Button } from '../ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '../ds/dialog';
import { Field, Input } from '../ds/text-field';
import { focusFirstField } from '../first-field';
import { message } from '../sending-parts';
import styles from '../settings.module.css';

export type Renaming = {
  path: string;
  what: string;
  name: string;
  help: string;
  longest?: number;
};

export const environmentRename = ({ id, name }: { id: string; name: string }): Renaming => ({
  path: `environments/${id}`,
  what: name,
  name,
  longest: 40,
  help: 'The team sees the new name at once. The id, the API keys and the data stay the same.',
});

export function RenameDialog({
  renaming,
  onClose,
}: {
  renaming: Renaming | undefined;
  onClose: () => void;
}) {
  return (
    <Dialog open={Boolean(renaming)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent onOpenAutoFocus={focusFirstField}>
        {renaming && <RenameForm {...renaming} onDone={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({
  path,
  what,
  name: current,
  help,
  longest = 120,
  onDone,
}: Renaming & { onDone: () => void }) {
  const rename = useAction(path, 'PATCH', false, { successMessage: 'Name changed' });
  const [name, setName] = useState(current);
  const [problem, setProblem] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (rename.isPending) return;
    if (!name.trim()) return setProblem('Enter a name.');
    if (name.trim() === current) return onDone();
    rename.mutate({ name: name.trim() }, { onSuccess: onDone });
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader title={`Rename ${what}`} description={help} closeDisabled={rename.isPending} />
      <DialogBody>
        <Field label="Name" error={problem || (rename.error ? message(rename.error) : undefined)}>
          <Input
            autoComplete="off"
            maxLength={longest}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setProblem('');
              rename.reset();
            }}
          />
        </Field>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={rename.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={rename.isPending}>
          Save name
        </Button>
      </DialogFooter>
    </form>
  );
}

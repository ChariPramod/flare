'use client';

import { useState } from 'react';
import { Button } from '../../../components/ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTrigger,
} from '../../../components/ds/dialog';
import { SecretOnce } from '../../../components/ds/secret-once';
import { Select, SelectItem } from '../../../components/ds/select';
import { Field, Input } from '../../../components/ds/text-field';
import { Specimen } from '../specimen';
import styles from './data.module.css';
import { Themes } from './display-themes';

const letters = 'abcdefghijkmnpqrstuvwxyz23456789';
const madeUp = (prefix: string, length = 32) =>
  prefix +
  Array.from({ length }, (_, index) => letters[(index * index * 7 + index * 11 + 5) % 32]).join('');

function CreateKey() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const change = (next: boolean) => {
    if (creating) return;
    setOpen(next);
    if (!next) return;
    setName('');
    setError('');
    setSecret(null);
  };
  const create = async () => {
    if (!name.trim()) return setError('Give the key a name.');
    setCreating(true);
    await new Promise((resolve) => setTimeout(resolve, 900));
    setSecret(madeUp('flare_live_'));
    setCreating(false);
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>
        <Button variant="primary">Create API key</Button>
      </DialogTrigger>
      <DialogContent onInteractOutside={(event) => event.preventDefault()}>
        {secret === null ? (
          <form
            className={styles.step}
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <DialogHeader
              title="Create API key"
              description="Your code uses it to send email from Northwind Studio."
            />
            <DialogBody>
              <div className={styles.form}>
                <Field label="Name" help="Say where you will use it." error={error}>
                  <Input
                    autoFocus
                    autoComplete="off"
                    placeholder="Production server"
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                      setError('');
                    }}
                  />
                </Field>
                <Field label="It may">
                  <Select defaultValue="send">
                    <SelectItem value="send">Send email</SelectItem>
                    <SelectItem value="full">Do everything</SelectItem>
                  </Select>
                </Field>
              </div>
            </DialogBody>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline">Cancel</Button>
              </DialogClose>
              <Button type="submit" variant="primary" loading={creating}>
                Create key
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div key="secret" data-reduced="fade" className={`${styles.step} ${styles.arrives}`}>
            <DialogHeader
              title="Your new key"
              description="Copy it now and keep it somewhere safe."
            />
            <DialogBody>
              <SecretOnce label="API key" value={secret} prefix="flare_live_" />
            </DialogBody>
            <DialogFooter>
              <DialogClose asChild>
                <Button autoFocus variant="primary">
                  Done
                </Button>
              </DialogClose>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function DataSecret() {
  return (
    <Specimen
      title="Secret shown once"
      description="Create a key, then press the eye. It hides itself after 30 seconds."
      motion="letters settle in 300ms, at once with reduced motion · copy to check: out 150ms, in 200ms"
      layout="block"
      replay
    >
      <div className={styles.stack}>
        <div className={styles.controls}>
          <CreateKey />
        </div>
        <Themes>
          <SecretOnce label="API key" value={madeUp('flare_live_')} prefix="flare_live_" />
          <SecretOnce
            defaultShown
            label="Signing secret"
            noun="secret"
            value={madeUp('whsec_')}
            prefix="whsec_"
          />
          <SecretOnce
            defaultShown
            label="Recovery codes"
            noun="list"
            value={[0, 1, 2, 3].map((index) => madeUp('', 48).slice(index * 8, index * 8 + 24))}
          />
        </Themes>
      </div>
    </Specimen>
  );
}

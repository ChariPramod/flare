'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useAction } from '../lib/api';
import { Button } from './ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { Select, SelectItem } from './ds/select';
import { Field, Input } from './ds/text-field';
import { ProblemBanner } from './sending-parts';
import styles from './sending.module.css';

export const regions: Record<string, string> = {
  'us-east-1': 'US East (N. Virginia)',
  'eu-west-1': 'Europe (Ireland)',
  'ap-south-1': 'Asia Pacific (Mumbai)',
};

export function AddDomain({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const create = useAction<{ id: string }>('domains', 'POST', false, {
    successMessage: 'Domain added',
  });
  const router = useRouter();
  const [name, setName] = useState('');
  const [region, setRegion] = useState('us-east-1');
  const [problem, setProblem] = useState('');
  const change = (next: boolean) => {
    if (create.isPending) return;
    create.reset();
    setProblem('');
    onOpenChange(next);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return setProblem('Enter the domain you want to send from.');
    create.mutate(
      { name: name.trim(), region },
      {
        onSuccess: (domain) => {
          onOpenChange(false);
          router.push(`/domains/${domain.id}`);
        },
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent>
        <form noValidate className={styles.dialogForm} onSubmit={submit}>
          <DialogHeader
            title="Add a sending domain"
            description="Use a domain or subdomain you own. We’ll generate the DNS records you need."
            closeDisabled={create.isPending}
          />
          <DialogBody>
            <div className={styles.fields}>
              <Field label="Domain name" error={problem}>
                <Input
                  name="name"
                  value={name}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="notifications.yourcompany.com"
                  onChange={(event) => {
                    setName(event.target.value);
                    setProblem('');
                  }}
                />
              </Field>
              <Field label="Region">
                <Select value={region} onValueChange={setRegion}>
                  {Object.entries(regions).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              <ProblemBanner title="The domain was not added" error={create.error} />
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={create.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={create.isPending}>
              Add domain
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

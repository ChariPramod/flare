'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ApiError, useAction } from '../lib/api';
import { Banner } from './ds/banner';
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
  const claim = useAction<{ domain_id: string }>('platform/domains/claim', 'POST', false, {
    successMessage: 'Claim started',
  });
  const held = create.error instanceof ApiError && create.error.status === 403;
  const router = useRouter();
  const [name, setName] = useState('');
  const [region, setRegion] = useState('us-east-1');
  const [problem, setProblem] = useState('');
  const change = (next: boolean) => {
    if (create.isPending || claim.isPending) return;
    create.reset();
    claim.reset();
    setProblem('');
    onOpenChange(next);
  };
  const show = (id: string) => {
    onOpenChange(false);
    router.push(`/domains/${id}`);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return setProblem('Enter the domain you want to send from.');
    create.mutate(
      { name: name.trim(), region },
      {
        onSuccess: ({ id }) => show(id),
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
                    create.reset();
                    claim.reset();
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
              {held ? (
                <Banner tone="amber" title="Another organization already uses this domain">
                  If {name.trim()} is yours, you can take it over. You prove it with one DNS record.
                </Banner>
              ) : (
                <ProblemBanner title="The domain was not added" error={create.error} />
              )}
              <ProblemBanner title="The claim was not started" error={claim.error} />
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={create.isPending}>
                Cancel
              </Button>
            </DialogClose>
            {held ? (
              <Button
                variant="primary"
                loading={claim.isPending}
                onClick={() =>
                  claim.mutate(
                    { name: name.trim(), region },
                    { onSuccess: ({ domain_id }) => show(domain_id) },
                  )
                }
              >
                Claim this domain
              </Button>
            ) : (
              <Button type="submit" variant="primary" loading={create.isPending}>
                Add domain
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

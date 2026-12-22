'use client';
import { useState } from 'react';
import { useAction, type Session } from '../lib/api';
import { ApiRequestButton } from './api-request';
import { momentText } from './campaign-model';
import { Button } from './ds/button';
import { DialogBody, DialogClose, DialogFooter, DialogHeader } from './ds/dialog';
import { Select, SelectItem } from './ds/select';
import { Field } from './ds/text-field';
import { ProblemBanner } from './sending-parts';
import { SaveKey } from './settings-key-create';
import { overlapEnd, overlaps, type ApiKey, type NewKey } from './settings-key-parts';
import styles from './settings.module.css';

export function RotateKey({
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
        description="You get a new key with the same access. Both work for a while, so nothing breaks while you replace the old one."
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
          <ol className={styles.steps}>
            <li>
              <b>Now</b> You copy the new key. It works at once.
            </li>
            {overlap === '0s' ? (
              <li>
                <b>Now</b> The old key ({item.prefix}…) is refused from its next request.
              </li>
            ) : (
              <>
                <li>
                  <b>Until {momentText(overlapEnd(overlap, new Date()))}</b> Both keys work. Put the
                  new one in every application that uses the old one.
                </li>
                <li>
                  <b>After that</b> The old key ({item.prefix}…) is refused. Its panel says when it
                  was last used, so you can see that nobody needs it any more.
                </li>
              </>
            )}
          </ol>
          <ProblemBanner title="The key was not rotated" error={rotate.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <ApiRequestButton
          title="Rotate a key with the API"
          description="For a job that replaces its own keys. It needs a key that may manage keys."
          call={{ method: 'POST', path: `/api-keys/${item.id}/rotate`, body: { overlap } }}
        />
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

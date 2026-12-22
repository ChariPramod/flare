'use client';

import { Eraser } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { keptAfter, type Erasure } from '../lib/contact-erase';
import styles from './contact-detail.module.css';
import { Button } from './ds/button';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { TextLink } from './ds/text-link';

export function EraseContact({
  id,
  open,
  close,
  left,
}: {
  id: string;
  open: boolean;
  close: () => void;
  left: () => void;
}) {
  const [erased, setErased] = useState<Erasure>();
  const kept = erased ? keptAfter(erased) : [];
  return (
    <>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => !next && close()}
        title="Erase everything about this person?"
        description="For someone who asks you to remove their data. Their name, address, custom fields and the content of every email you sent them go away for good. Your campaign results keep their numbers, but no longer show who it was. Emails that wait for this person are canceled."
        confirmLabel="Erase for good"
        icon={<Eraser size={18} aria-hidden="true" />}
        onConfirm={async () => {
          setErased(await api<Erasure>(`platform/contacts/${id}/erase`, 'POST', {}));
        }}
      />
      <Dialog open={Boolean(erased) && !open} onOpenChange={(next) => !next && left()}>
        <DialogContent>
          <DialogHeader
            title="This person is erased"
            description={
              erased?.removed.emails
                ? `Their contact and the content of ${erased.removed.emails.toLocaleString('en')} ${erased.removed.emails === 1 ? 'email' : 'emails'} are gone.`
                : 'Their contact is gone.'
            }
          />
          <DialogBody>
            {kept.length > 0 ? (
              <div className={styles.kept}>
                <h3>What stays</h3>
                <ul>
                  {kept.map(({ text, href, link }) => (
                    <li key={text}>
                      {text} {href && <TextLink href={href}>{link}</TextLink>}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className={styles.nothing}>Nothing that names this person is left.</p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="primary" onClick={left}>
              Back to contacts
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

'use client';

import { api } from '../../lib/api';
import { ConfirmDialog } from '../ds/dialog';
import { TextLink } from '../ds/text-link';
import { toast } from '../ds/toast';
import styles from './people.module.css';
import { personName, type Person } from './person';
import { usePeopleReload } from './use-people-reload';

export function DeletePerson({
  person,
  open,
  close,
  left,
}: {
  person: Person;
  open: boolean;
  close: () => void;
  left: () => void;
}) {
  const reload = usePeopleReload();
  const name = personName(person);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={`Delete ${name}?`}
      description={
        <span className={styles.consequences}>
          <span>
            <strong>Goes for good:</strong> the profile, preferences and topics, the messages in
            their inbox, and runs that still wait.
          </span>
          <span>
            <strong>Stays:</strong> emails already sent
            {person.email ? (
              <>
                . To remove those too, erase{' '}
                <TextLink href={`/audience/contacts?${new URLSearchParams({ q: person.email })}`}>
                  their contact
                </TextLink>
                .
              </>
            ) : (
              '.'
            )}{' '}
            Finished runs stay without personal data.
          </span>
          <span>A trigger for the same ID adds them again.</span>
        </span>
      }
      confirmLabel="Delete person"
      cancelLabel="Keep them"
      onConfirm={async () => {
        await api(`platform/subscribers/${encodeURIComponent(person.subscriber_id)}`, 'DELETE');
        toast.success(`${name} is deleted`);
        await reload('none');
        left();
      }}
    />
  );
}

'use client';

import { Ban, Copy, Ellipsis, ListMinus, ListPlus, Mail, Trash2, UserRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { hrefOf } from '../lib/connections';
import { contactName, type ContactLine } from '../lib/contacts';
import type { BulkAsk } from './contact-bulk';
import styles from './contacts.module.css';
import { IconButton } from './ds/button';
import { RowActions } from './ds/data-table';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from './ds/menu';
import { toast } from './ds/toast';

export function ContactRowMenu({
  contact,
  writable,
  list,
  listItems,
  ask,
}: {
  contact: ContactLine;
  writable: boolean;
  list?: BulkAsk['list'];
  listItems: (chosen: Omit<BulkAsk, 'kind'>) => ReactNode;
  ask: (question: BulkAsk) => void;
}) {
  const router = useRouter();
  const one = { ids: [contact.id], who: contactName(contact) || contact.email };
  return (
    <RowActions>
      <Menu>
        <MenuTrigger asChild>
          <IconButton label={`Actions for ${contact.email}`} size="sm">
            <Ellipsis aria-hidden="true" />
          </IconButton>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem
            icon={<UserRound size={16} />}
            onSelect={() => router.push(hrefOf('contact', contact))}
          >
            Open
          </MenuItem>
          <MenuItem
            icon={<Mail size={16} />}
            onSelect={() => router.push(hrefOf('email', { filter: { contact_id: contact.id } }))}
          >
            See their emails
          </MenuItem>
          <MenuItem
            icon={<Copy size={16} />}
            onSelect={() =>
              void navigator.clipboard.writeText(contact.email).then(
                () => toast.success('Email address copied'),
                () => toast.error('Your browser did not allow the copy'),
              )
            }
          >
            Copy email address
          </MenuItem>
          {writable && (
            <>
              <MenuSub>
                <MenuSubTrigger icon={<ListPlus size={16} />}>Add to list</MenuSubTrigger>
                <MenuSubContent className={styles.longMenu}>{listItems(one)}</MenuSubContent>
              </MenuSub>
              {list && (
                <MenuItem
                  icon={<ListMinus size={16} />}
                  onSelect={() => ask({ ...one, kind: 'remove_from_segment', list })}
                >
                  Remove from this list
                </MenuItem>
              )}
              <MenuSeparator />
              {!contact.unsubscribed && (
                <MenuItem
                  icon={<Ban size={16} />}
                  onSelect={() => ask({ ...one, kind: 'unsubscribe' })}
                >
                  Unsubscribe
                </MenuItem>
              )}
              <MenuItem
                tone="danger"
                icon={<Trash2 size={16} />}
                onSelect={() => ask({ ...one, kind: 'delete' })}
              >
                Delete
              </MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
    </RowActions>
  );
}

'use client';
import { date } from '../../lib/api';
import { ApiRequestButton } from '../api-request';
import { Connections } from '../connections';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader } from '../ds/drawer';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import type { Inbox } from './data';
import styles from './dialogs.module.css';

export function AboutInbox({
  inbox,
  open,
  onOpenChange,
}: {
  inbox: Inbox;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent>
        <DrawerHeader
          title={`About ${inbox.name}`}
          description="Where its mail comes from, and what it is connected to."
        />
        <DrawerBody>
          <div className={styles.fields}>
            <KeyValueList>
              <KeyValue label="Address" copy={inbox.email_address}>
                {inbox.email_address}
              </KeyValue>
              <KeyValue label="Sender name">{inbox.from_name || 'None'}</KeyValue>
              <KeyValue label="Mail comes from">
                {inbox.receiving_address
                  ? 'Your mail provider, which forwards it'
                  : 'The domain, directly'}
              </KeyValue>
              {inbox.receiving_address && (
                <KeyValue label="Forward mail to" copy={inbox.receiving_address}>
                  {inbox.receiving_address}
                </KeyValue>
              )}
              <KeyValue label="Created">{date(inbox.created_at)}</KeyValue>
              <KeyValue label="Inbox ID" mono copy={inbox.id}>
                {inbox.id}
              </KeyValue>
            </KeyValueList>
            <span>
              <ApiRequestButton
                label="Read its mail with the API"
                title="Read the conversations of this inbox"
                call={{
                  path: `/inboxes/${inbox.id}/threads`,
                  query: { folders: 'inbox', read: false, limit: 20 },
                }}
              />
            </span>
            <Connections
              kind="inbox"
              id={inbox.id}
              missing={{ 'receiving-rule': null, 'inbox-thread': null, email: null }}
            />
          </div>
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

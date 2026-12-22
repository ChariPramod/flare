'use client';
import { Send } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { pretty } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { TableTitle } from '../ds/data-table';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { SearchField } from '../ds/search-field';
import { TextLink } from '../ds/text-link';
import { TableCard } from '../monitoring/table-card';
import { useTyped, writeAddress } from '../sending-list';
import { useAddressItem } from './address';
import { useEventTypes } from './event-picker';
import styles from './operations.module.css';
import { listenersOf, webhookName, type EventType, type Webhook } from './webhook-data';
import { TestDialog } from './webhook-dialogs';

export function EventCatalogue({ webhooks, writable }: { webhooks: Webhook[]; writable: boolean }) {
  const query = useEventTypes();
  const search = useSearchParams().get('q') ?? '';
  const [typed, type] = useTyped(search, (q) => writeAddress('', { q }));
  const item = useAddressItem('event');
  const [testing, setTesting] = useState(false);
  const all = query.data?.data ?? [];
  const wanted = typed.trim().toLowerCase();
  const rows = all.filter(({ type: name, description }) =>
    `${name} ${description}`.toLowerCase().includes(wanted),
  );
  const event = all.find(({ type: name }) => name === item.id);
  const listeners = event ? listenersOf(webhooks, event.type) : [];
  const open = webhooks.filter(({ status }) => status === 'enabled');
  return (
    <>
      <TableCard<EventType>
        title="Events"
        note="Everything Flare can tell your server, with an example of each."
        action={
          <SearchField
            tone="surface"
            label="Search events"
            placeholder="Search, for example bounced"
            value={typed}
            onChange={(change) => type(change.target.value)}
          />
        }
        query={query}
        rows={rows}
        rowId={({ type: name }) => name}
        rowName={({ type: name }) => name}
        onRowOpen={({ type: name }) => item.show(name)}
        noun="events"
        lines={2}
        empty={{ title: 'No event matches', text: `Nothing is called “${typed.trim()}”.` }}
        columns={[
          {
            id: 'type',
            header: 'Event',
            cell: ({ type: name, description }) => (
              <TableTitle title={<code>{name}</code>} detail={description} />
            ),
          },
          {
            id: 'sent',
            header: 'Sent to',
            width: 240,
            cell: ({ type: name }) => {
              const names = listenersOf(webhooks, name).map(webhookName).join(', ');
              return <span title={names}>{names || 'No endpoint'}</span>;
            },
          },
        ]}
      />
      <Drawer open={item.open} onOpenChange={(next) => !next && item.close()}>
        <DrawerContent>
          {event && (
            <>
              <DrawerHeader title={event.type} description={event.description} />
              <DrawerBody>
                <div className={styles.body}>
                  <section className={styles.part}>
                    <h3>Sent to</h3>
                    {listeners.length ? (
                      <ul className={styles.links}>
                        {listeners.map((webhook) => (
                          <li key={webhook.id}>
                            <TextLink href={hrefOf('webhook', webhook)}>
                              {webhookName(webhook)}
                            </TextLink>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>No endpoint listens to this event. Edit one, or add one, to receive it.</p>
                    )}
                    <TextLink
                      href={hrefOf('webhook-delivery', { filter: { type: event.type } })}
                      arrow
                    >
                      Deliveries of this event
                    </TextLink>
                  </section>
                  <section className={styles.part}>
                    <h3>What it carries</h3>
                    <CodeBlock language="json" code={pretty(event.sample)} />
                  </section>
                </div>
              </DrawerBody>
              {writable && open.length > 0 && (
                <DrawerFooter>
                  <Button
                    variant="primary"
                    leading={<Send size={16} aria-hidden="true" />}
                    onClick={() => setTesting(true)}
                  >
                    Send this as a test
                  </Button>
                </DrawerFooter>
              )}
            </>
          )}
        </DrawerContent>
      </Drawer>
      {testing && event && (
        <TestDialog webhooks={open} event={event.type} onClose={() => setTesting(false)} />
      )}
    </>
  );
}

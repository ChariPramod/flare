'use client';

import { PencilLine, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, useApi } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { addContactCall } from '../../lib/contact-request';
import { requestCode } from '../../lib/request-code';
import { consoleHref, useApiAddress } from '../api-request';
import { CodeSamples } from '../code-samples';
import { useReload } from '../content-parts';
import type { CustomFieldRow } from '../custom-fields';
import { StatusPill } from '../ds/badge';
import { Button } from '../ds/button';
import { ConfirmDialog } from '../ds/dialog';
import { DrawerBody, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { TextLink } from '../ds/text-link';
import { toast } from '../ds/toast';
import { EventArrivals } from './event-arrivals';
import { EventForm } from './event-fields';
import { SendEvent } from './event-send';
import styles from './events.module.css';
import {
  contactCreated,
  fieldTypes,
  samplePayload,
  sendEventCall,
  type KnownEvent,
  type Listener,
} from './events';
import type { Automation } from './use-automation-draft';

function Listeners({ title, rows }: { title: string; rows: Listener[] }) {
  return (
    <section className={styles.part}>
      <h3>{title}</h3>
      <ul className={styles.lines}>
        {rows.map((automation) => (
          <li key={automation.id}>
            <TextLink variant="inherit" href={hrefOf('automation', automation)}>
              {automation.name}
            </TextLink>
            <StatusPill tone={automation.enabled ? 'sage' : 'neutral'}>
              {automation.enabled ? 'Active' : 'Paused'}
            </StatusPill>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function EventDetail({
  event,
  automations,
  writable,
  onClose,
}: {
  event: KnownEvent;
  automations: Automation[];
  writable: boolean;
  onClose: () => void;
}) {
  const { name, definition, starts, continues } = event;
  const address = useApiAddress();
  const reload = useReload('events');
  const custom = useApi<CustomFieldRow[]>('contact-properties');
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const builtIn = name === contactCreated;
  const uses = automations.find(({ definition: { trigger } }) => trigger === name)?.definition;
  const fields = Object.entries(definition?.schema ?? {});
  const call = builtIn
    ? addContactCall(custom.data ?? [])
    : sendEventCall(name, samplePayload(definition?.schema, uses));
  return (
    <>
      <DrawerHeader
        title={<span className={styles.name}>{name}</span>}
        description={
          builtIn
            ? 'Arrives by itself each time a contact is added.'
            : 'Arrives when your app sends it for a contact.'
        }
      />
      <DrawerBody>
        <div className={styles.stack}>
          {starts.length > 0 && <Listeners title="Starts" rows={starts} />}
          {continues.length > 0 && <Listeners title="Runs that wait for it" rows={continues} />}
          {!starts.length && !continues.length && (
            <p className={styles.note}>
              No automation listens to it yet.{' '}
              <TextLink
                href={`/automations?${new URLSearchParams({ create: '1', trigger: name })}`}
              >
                Create one that starts with it
              </TextLink>
              .
            </p>
          )}
          {!builtIn && (
            <section className={styles.part}>
              <div className={styles.head}>
                <h3>Fields</h3>
                {writable && (
                  <Button
                    size="xs"
                    variant="ghost"
                    leading={<PencilLine size={14} aria-hidden="true" />}
                    onClick={() => setEditing(true)}
                  >
                    {fields.length ? 'Edit fields' : 'Name its fields'}
                  </Button>
                )}
              </div>
              {fields.length ? (
                <ul className={styles.lines}>
                  {fields.map(([field, type]) => (
                    <li key={field}>
                      <code>{field}</code>
                      <span>{fieldTypes[type]}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.note}>
                  Any data is accepted. Name the fields and Flare refuses values of the wrong type.
                </p>
              )}
            </section>
          )}
          <EventArrivals event={name} />
          <section className={styles.part} data-tour="automations-event-code">
            <div className={styles.head}>
              <h3>{builtIn ? 'Add a contact from your app' : 'Send it from your app'}</h3>
              <TextLink href={consoleHref(call)}>Try it in the console</TextLink>
            </div>
            <CodeSamples samples={requestCode(call, address)} />
          </section>
          {writable && (
            <SendEvent key={definition?.updated_at ?? 'open'} event={event} uses={uses} />
          )}
        </div>
      </DrawerBody>
      {writable && definition && (
        <DrawerFooter>
          <Button
            variant="danger-outline"
            leading={<Trash2 size={16} aria-hidden="true" />}
            onClick={() => setDeleting(true)}
          >
            Forget its fields
          </Button>
        </DrawerFooter>
      )}
      <EventForm
        key={definition?.updated_at ?? 'new'}
        event={name}
        definition={definition}
        open={editing}
        onClose={() => setEditing(false)}
      />
      {definition && (
        <ConfirmDialog
          open={deleting}
          onOpenChange={setDeleting}
          title={`Forget the fields of ${name}?`}
          description={
            starts.length + continues.length
              ? 'Automations keep listening to this event. Flare no longer checks its data.'
              : 'The event leaves this list. Your app can still send it.'
          }
          confirmLabel="Forget its fields"
          onConfirm={async () => {
            await api(`platform/events/${definition.id}`, 'DELETE');
            toast.success('Fields forgotten');
            if (!starts.length && !continues.length) onClose();
            await reload();
          }}
        />
      )}
    </>
  );
}

'use client';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useAction } from '../../lib/api';
import { Banner } from '../ds/banner';
import { Button, IconButton } from '../ds/button';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from '../ds/dialog';
import { Switch } from '../ds/switch';
import { Field, Input, PasswordInput } from '../ds/text-field';
import { withCode } from '../monitoring/parts';
import { EventPicker } from './event-picker';
import styles from './operations.module.css';
import {
  changesServer,
  headerProblem,
  headersOf,
  type HeaderRow,
  type Webhook,
} from './webhook-data';

const mostHeaders = 10;
const emptyRow = { name: '', value: '' };
const again = (names: string[]): HeaderRow[] => names.map((name) => ({ name, value: '' }));

function HeadersPart({
  stored,
  rows,
  moved,
  tried,
  onChange,
}: {
  stored: string[];
  rows: HeaderRow[] | null;
  moved: boolean;
  tried: boolean;
  onChange: (rows: HeaderRow[] | null) => void;
}) {
  if (!rows)
    return (
      <div className={styles.headers}>
        <p>
          {stored.length ? (
            <>
              Sent with every delivery: {stored.map((name) => withCode(`\`${name}\` `))}
              Flare does not show the values again.
            </>
          ) : (
            'Add a header when your own gateway asks for one, for example a key.'
          )}
        </p>
        <Button
          size="sm"
          leading={!stored.length && <Plus size={16} />}
          onClick={() => onChange(stored.length ? again(stored) : [emptyRow])}
        >
          {stored.length ? 'Replace headers' : 'Add a header'}
        </Button>
      </div>
    );
  const set = (index: number, change: Partial<HeaderRow>) =>
    onChange(rows.map((row, at) => (at === index ? { ...row, ...change } : row)));
  return (
    <div className={styles.headers}>
      {moved && (
        <Banner tone="amber" title="This is another server">
          Flare does not pass stored values to a new server by itself. Enter them again, or remove
          the headers.
        </Banner>
      )}
      {rows.map((row, index) => {
        const problem = tried ? headerProblem(row) : undefined;
        return (
          <div key={index} className={styles.headerRow}>
            <Field label={`Header ${index + 1} name`}>
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                placeholder="x-gateway-key"
                value={row.name}
                onChange={(event) => set(index, { name: event.target.value })}
              />
            </Field>
            <Field label="Value" error={problem}>
              <PasswordInput
                autoComplete="off"
                maxLength={2000}
                value={row.value}
                onChange={(event) => set(index, { value: event.target.value })}
              />
            </Field>
            <IconButton
              label={`Remove header ${row.name || index + 1}`}
              onClick={() => onChange(rows.filter((_, at) => at !== index))}
            >
              <Trash2 size={16} aria-hidden="true" />
            </IconButton>
          </div>
        );
      })}
      {!rows.length && stored.length > 0 && <p>Saving removes every header.</p>}
      <div className={styles.buttons}>
        {rows.length < mostHeaders && (
          <Button
            size="sm"
            leading={<Plus size={16} />}
            onClick={() => onChange([...rows, emptyRow])}
          >
            Add a header
          </Button>
        )}
        {stored.length > 0 && !moved && (
          <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
            Keep the stored headers
          </Button>
        )}
      </div>
    </div>
  );
}

export function EndpointDialog({
  webhook,
  onSaved,
  onClose,
}: {
  webhook?: Webhook;
  onSaved: (result: { signing_secret?: string }) => void;
  onClose: () => void;
}) {
  const stored = webhook?.header_names ?? [];
  const [name, setName] = useState(webhook?.name ?? '');
  const [url, setUrl] = useState(webhook?.endpoint ?? '');
  const [events, setEvents] = useState(webhook?.events ?? ['email.*']);
  const [headers, setHeaders] = useState<HeaderRow[] | null>(null);
  const [enabled, setEnabled] = useState(webhook?.status !== 'disabled');
  const [tried, setTried] = useState(false);
  const save = useAction<{ signing_secret?: string }>(
    webhook ? `platform/webhooks/${webhook.id}` : 'platform/webhooks',
    webhook ? 'PATCH' : 'POST',
    false,
    { successMessage: webhook ? 'Webhook saved' : 'Webhook added' },
  );
  const moved = stored.length > 0 && changesServer(webhook!.endpoint, url.trim());
  const rows = headers ?? (moved ? again(stored) : null);
  const problems = {
    name: name.trim() ? undefined : 'Give the endpoint a name',
    url: URL.canParse(url.trim()) ? undefined : 'Enter a full address that starts with https://',
    events: events.length ? undefined : 'Choose one event at least',
    headers: rows?.map(headerProblem).find(Boolean),
  };
  const shown: Partial<typeof problems> = tried ? problems : {};
  const submit = () => {
    setTried(true);
    if (Object.values(problems).some(Boolean)) return;
    save.mutate(
      {
        name: name.trim(),
        endpoint: url.trim(),
        events,
        status: enabled ? 'enabled' : 'disabled',
        ...(rows && { headers: headersOf(rows) }),
      },
      {
        onSuccess: (result) => {
          onClose();
          onSaved(result);
        },
      },
    );
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent size="wide">
        <DialogHeader
          title={webhook ? 'Edit webhook' : 'Add a webhook'}
          description="Flare signs every request with a secret that only this endpoint has."
        />
        <DialogBody>
          <form
            id="webhook"
            noValidate
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <Field label="Endpoint name" error={shown.name}>
              <Input
                maxLength={120}
                placeholder="Order service"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label="URL" error={shown.url}>
              <Input
                type="url"
                maxLength={2000}
                placeholder="https://api.yourcompany.com/events"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </Field>
            <fieldset className={styles.group}>
              <legend>Events</legend>
              <EventPicker events={events} onChange={setEvents} />
              {shown.events && (
                <p role="alert" data-tone="red">
                  {shown.events}
                </p>
              )}
            </fieldset>
            <fieldset className={styles.group}>
              <legend>Request headers</legend>
              <HeadersPart
                stored={stored}
                rows={rows}
                moved={moved}
                tried={tried}
                onChange={setHeaders}
              />
            </fieldset>
            <Switch
              label="Send events to this endpoint"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
            {save.error && <Banner tone="red">{withCode(save.error.message)}</Banner>}
          </form>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="webhook" variant="primary" loading={save.isPending}>
            Save endpoint
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

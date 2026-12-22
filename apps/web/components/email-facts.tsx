'use client';
import { Paperclip } from 'lucide-react';
import { useState } from 'react';
import { date, useAction, useApi } from '../lib/api';
import { hrefOf, type Connections } from '../lib/connections';
import { suppressionHref } from '../lib/suppressions';
import type { EmailRequest } from './compose-parts';
import { Badge } from './ds/badge';
import { Button } from './ds/button';
import { DataList, DataListItem } from './ds/data-list';
import { formatBytes } from './ds/files';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { SectionCard } from './ds/page-layout';
import { Field, Input } from './ds/text-field';
import { TextLink } from './ds/text-link';
import { tagHref, tagText } from './email-filter';
import type { Email, EmailExtras } from './email-model';
import { DeliveryPill, message as textOf, waitingToLeave, words } from './sending-parts';
import styles from './sending.module.css';

export function ScheduleCard({ id }: { id: string }) {
  const [schedule, setSchedule] = useState('');
  const reschedule = useAction(`emails/${id}`, 'PATCH');
  return (
    <SectionCard title="Schedule">
      <form
        className={styles.fields}
        onSubmit={(event) => {
          event.preventDefault();
          if (!schedule.trim() || reschedule.isPending) return;
          reschedule.mutate({ scheduled_at: schedule }, { onSuccess: () => setSchedule('') });
        }}
      >
        <Field
          label="Reschedule"
          help="Write it as you say it, like tomorrow at 9am. Times are in UTC."
          error={reschedule.error && textOf(reschedule.error)}
        >
          <Input
            value={schedule}
            autoComplete="off"
            placeholder="tomorrow at 9am"
            onChange={(event) => setSchedule(event.target.value)}
          />
        </Field>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={!schedule.trim()}
          loading={reschedule.isPending}
        >
          Update schedule
        </Button>
      </form>
    </SectionCard>
  );
}

export function DeliveryFacts({ email, extras }: { email: Email; extras?: EmailExtras }) {
  const { request, traffic_class, route_snapshot: route } = email;
  const planned = email.scheduled_at !== email.created_at;
  return (
    <SectionCard title="Delivery details">
      <KeyValueList>
        <KeyValue label="From" copy={request.from}>
          {request.from}
        </KeyValue>
        {request.reply_to?.length ? (
          <KeyValue label="Reply to">{request.reply_to.join(', ')}</KeyValue>
        ) : null}
        <KeyValue label="Created">{date(email.created_at)}</KeyValue>
        {planned && <KeyValue label="Scheduled">{date(email.scheduled_at)}</KeyValue>}
        <KeyValue label="Kind of email">
          {traffic_class ? words(traffic_class) : 'Not classified'}
        </KeyValue>
        {Boolean(extras?.size_bytes) && (
          <KeyValue label="Size">{formatBytes(extras!.size_bytes!)}</KeyValue>
        )}
        {route && (
          <KeyValue label="Provider route">
            {route.id} · Revision {route.revision}
          </KeyValue>
        )}
        <KeyValue label="Email ID" mono copy={email.id}>
          {email.id}
        </KeyValue>
      </KeyValueList>
    </SectionCard>
  );
}

const times = (count: number, verb: string) =>
  count > 0 && `${verb} ${count === 1 ? 'once' : `${count.toLocaleString('en')} times`}`;

function recipientDetail(kind: string, extra?: EmailExtras['recipients'][number]) {
  return [
    words(kind),
    extra && times(extra.open_count, 'opened'),
    extra && times(extra.click_count, 'clicked'),
    extra?.error,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function Recipients({ email, extras }: { email: Email; extras?: EmailExtras }) {
  const connected = useApi<Connections>(`connections/email/${email.id}`, 30000);
  const find = (kind: 'contact' | 'suppression', address: string) =>
    connected.data?.data.find((item) => item.kind === kind && item.name === address);
  return (
    <DataList title="Recipients" count={email.recipients.length} data-tour="emails-recipients">
      {email.recipients.map(({ address, kind, status }) => {
        const contact = find('contact', address);
        const blocked = find('suppression', address);
        return (
          <DataListItem
            key={`${kind}/${address}`}
            title={<span title={address}>{address}</span>}
            detail={
              <>
                {recipientDetail(
                  kind,
                  extras?.recipients.find((item) => item.address === address && item.kind === kind),
                )}
                <span className={styles.rowLinks}>
                  {contact && <TextLink href={hrefOf('contact', contact)}>Contact</TextLink>}
                  {blocked && (
                    <TextLink href={suppressionHref(address)}>Why it is blocked</TextLink>
                  )}
                  <TextLink href={hrefOf('email', { filter: { to: address } })}>
                    All emails to them
                  </TextLink>
                </span>
              </>
            }
            status={
              <DeliveryPill
                status={
                  status === 'queued' && waitingToLeave.includes(email.status)
                    ? email.status
                    : status
                }
              />
            }
          />
        );
      })}
    </DataList>
  );
}

export function Labels({ request }: { request: EmailRequest }) {
  const headers = Object.entries(request.headers ?? {});
  if (!request.tags?.length && !headers.length) return null;
  return (
    <SectionCard title="Tags and headers">
      <KeyValueList>
        {request.tags?.map((tag) => (
          <KeyValue key={tagText(tag)} label={tag.name}>
            <TextLink href={tagHref(tag)} title="Show every email with this tag">
              {tag.value || 'Set'}
            </TextLink>
          </KeyValue>
        ))}
        {headers.map(([name, value]) => (
          <KeyValue key={name} label={name} mono copy={value}>
            {value}
          </KeyValue>
        ))}
      </KeyValueList>
    </SectionCard>
  );
}

export function Files({
  request,
  files,
}: {
  request: EmailRequest;
  files?: EmailExtras['attachments'];
}) {
  if (files?.length)
    return (
      <DataList title="Attachments" count={files.length}>
        {files.map(({ id, filename, size, content_type, download_url }) => (
          <DataListItem
            key={id}
            leading={<Paperclip size={16} aria-hidden="true" />}
            title={filename || 'Unnamed'}
            detail={`${formatBytes(size)} · ${content_type}`}
            action={
              <TextLink href={download_url} external>
                Open
              </TextLink>
            }
          />
        ))}
      </DataList>
    );
  if (!request.attachments.length) return null;
  return (
    <SectionCard title="Attachments">
      <ul className={styles.files}>
        {request.attachments.map(({ filename, content_type, size }, index) => (
          <li key={index}>
            <Paperclip size={16} aria-hidden="true" />
            <span>{filename || 'Unnamed'}</span>
            <Badge>{size === undefined ? content_type : formatBytes(size)}</Badge>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

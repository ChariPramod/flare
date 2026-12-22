'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ContactSummary, HomeDomain } from '../../../lib/campaign-home';
import { useAction, useApi, type Session } from '../../../lib/api';
import { Button, ErrorBox, Field, Modal } from '../../ui';
import { Flag, Hand, Mail, MailX, UserMinus } from 'lucide-react';
import {
  inboxSeen,
  saveInboxSeen,
  type TestEmail,
  useDays,
  useQuiet,
  useSuppressions,
  useTestInbox,
} from './data';
import { ago, dayStart, outcomes, plural, whole } from './numbers';
import { AddButton, Dot, More, QuerySection, Row, Rows, SegmentedBar, type Tone } from './parts';
import type { SectionProps } from './types';
import styles from './sections.module.css';

const domainState = (status: string) =>
  status === 'verified'
    ? (['sage', 'Verified'] as const)
    : status === 'failed'
      ? (['red', 'Failed'] as const)
      : (['amber', 'Pending'] as const);

export function DomainsSection({ id, writable }: SectionProps) {
  const query = useQuiet<HomeDomain[]>('domains', 30);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <QuerySection
        query={query}
        label="Domains"
        empty="No domains yet"
        isEmpty={(rows) => !rows.length}
        action={writable && <AddButton label="Add a domain" onClick={() => setAdding(true)} />}
      >
        {(rows) => (
          <>
            <Rows>
              {rows.slice(0, 6).map((domain) => {
                const [tone, label] = domainState(domain.status);
                return (
                  <Row
                    key={domain.id}
                    href={`/domains/${domain.id}`}
                    selected={domain.id === id}
                    leading={<Dot tone={tone} />}
                    title={domain.name}
                    trailing={
                      <span className={styles.word} data-tone={tone}>
                        {label}
                      </span>
                    }
                  />
                );
              })}
            </Rows>
            {id && <More href="/domains" shown={6} total={rows.length} />}
          </>
        )}
      </QuerySection>
      {adding && <NewDomain close={() => setAdding(false)} />}
    </>
  );
}

function NewDomain({ close }: { close: () => void }) {
  const router = useRouter();
  const create = useAction<HomeDomain>('domains', 'POST', false, {
    successMessage: 'Domain added',
  });
  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      pending={create.isPending}
      title="Add a sending domain"
      description="Use a domain or subdomain you own. We’ll generate the DNS records you need."
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate(Object.fromEntries(new FormData(event.currentTarget)), {
            onSuccess: (domain) => {
              close();
              router.push(`/domains/${domain.id}`);
            },
          });
        }}
      >
        <Field label="Domain name">
          <input required name="name" placeholder="notifications.yourcompany.com" />
        </Field>
        <Field label="Region">
          <select name="region">
            <option value="us-east-1">US East (N. Virginia)</option>
            <option value="eu-west-1">Europe (Ireland)</option>
            <option value="ap-south-1">Asia Pacific (Mumbai)</option>
          </select>
        </Field>
        <ErrorBox error={create.error} />
        <div className="dialog-actions">
          <Button className="primary" disabled={create.isPending}>
            Add domain
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function Tally({
  total,
  rows,
}: {
  total: string;
  rows: {
    label: string;
    code?: string;
    value: number;
    tone: Tone;
    part?: number;
    href?: string;
  }[];
}) {
  return (
    <>
      <div className={styles.bar}>
        <SegmentedBar
          label={`${total}: ${rows.map((row) => `${row.label} ${row.value}`).join(', ')}`}
          parts={rows.map((row) => ({ value: row.part ?? row.value, tone: row.tone }))}
        />
      </div>
      <Rows>
        {rows.map((row) => (
          <Row
            key={row.label}
            href={row.href}
            fresh
            leading={<Dot tone={row.tone} />}
            title={row.label}
            trailing={
              <>
                {row.code && <span className={styles.code}>{row.code}</span>}
                <span className={styles.strong}>{whole(row.value)}</span>
              </>
            }
          />
        ))}
      </Rows>
    </>
  );
}

export function SentSection() {
  const query = useDays(dayStart(new Date(), 29));
  return (
    <QuerySection
      query={query}
      label="By status"
      empty="No emails in the last 30 days"
      isEmpty={({ totals }) => !(totals.sent + totals.failed + totals.suppressed)}
      note={() => '30 days'}
    >
      {({ totals }) => {
        const result = outcomes(totals);
        return (
          <Tally
            total={`${plural(totals.sent, 'email')} sent in 30 days`}
            rows={[
              {
                label: 'Delivered',
                value: result.delivered,
                part: result.unopened,
                tone: 'sage',
              },
              { label: 'Opened', value: result.opened, tone: 'ink' },
              { label: 'Bounced', value: result.bounced, tone: 'amber' },
              { label: 'Failed', value: result.failed, tone: 'red' },
            ]}
          />
        );
      }}
    </QuerySection>
  );
}

const bounces = ['hard_bounce', 'soft_bounce', 'unknown_bounce'];
export function SuppressionsSection() {
  const query = useSuppressions();
  const contacts = useQuiet<ContactSummary>('contacts/summary', 30).data;
  return (
    <QuerySection
      query={query}
      label="By reason"
      empty="No blocked addresses"
      isEmpty={({ total }) => !total && contacts?.unsubscribed === 0}
    >
      {({ reasons }) => {
        const count = (names: string[]) =>
          reasons.reduce((sum, row) => (names.includes(row.reason) ? sum + row.count : sum), 0);
        return (
          <Rows>
            <Row leading={<MailX />} title="Bounced" trailing={whole(count(bounces))} />
            <Row leading={<Flag />} title="Complained" trailing={whole(count(['complaint']))} />
            <Row
              leading={<UserMinus />}
              title="Unsubscribed"
              href="/audience/contacts?status=unsubscribed"
              trailing={contacts && whole(contacts.unsubscribed)}
            />
            <Row leading={<Hand />} title="Added by hand" trailing={whole(count(['manual']))} />
          </Rows>
        );
      }}
    </QuerySection>
  );
}

export function TestInboxSection({ id }: SectionProps) {
  const query = useTestInbox();
  const environment = useApi<Session>('session').data?.principal.environmentId;
  const newest = query.data?.data[0]?.created_at;
  const [before] = useState(() => (environment ? inboxSeen(environment) : ''));
  const unread = (email: TestEmail) => email.created_at > before && email.id !== id;
  useEffect(() => {
    if (environment && newest) saveInboxSeen(environment, newest);
  }, [environment, newest]);
  return (
    <QuerySection
      query={query}
      label="Latest"
      empty="Nothing captured yet"
      isEmpty={({ data }) => !data.length}
      note={({ data }) => {
        const count = data.filter(unread).length;
        return count > 0 && `${count} unread`;
      }}
    >
      {({ data }) => (
        <Rows>
          {data.slice(0, 4).map((email) => (
            <Row
              key={email.id}
              href={`/test-inbox/${email.id}`}
              selected={email.id === id}
              leading={unread(email) ? <Dot tone="ink" /> : <Mail />}
              title={email.subject || '(No subject)'}
              detail={email.to.join(', ')}
              trailing={ago(email.created_at)}
            />
          ))}
        </Rows>
      )}
    </QuerySection>
  );
}

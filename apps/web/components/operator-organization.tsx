'use client';
import Link from 'next/link';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { date, isMissing, useAction, useApi } from '../lib/api';
import { Badge, Button, Empty, ErrorBox, Field, Loading, Modal } from './ui';
import { OperatorAudit, PolicyMoved } from './operator-audit';
import { InviteResult } from './operator-organizations';
import { isStale, OperatorPolicy } from './operator-policy';
import type { Policy } from './operator-policy';
import { suspensionReason } from '../lib/campaign-home';
import { count, percent, stateLabels, stateTones } from './operator-types';
import type { OrganizationDetail, OwnerInvite } from './operator-types';
import styles from './operator.module.css';

const tabs = [
  ['summary', 'Summary'],
  ['sending', 'Sending policy'],
  ['audit', 'Staff actions'],
] as const;

export function OperatorOrganization({ id }: { id: string }) {
  const query = useApi<OrganizationDetail>(`operator/organizations/${id}`, 30000);
  const policy = useApi<Policy>(`operator/sending-policies/${id}`);
  const [tab, setTab] = useState<(typeof tabs)[number][0]>('summary');
  const [saving, setSaving] = useState(false);
  const [change, setChange] = useState<'suspended' | 'approved' | null>(null);
  if (query.isPending) return <Loading />;
  if (isMissing(query.error))
    return (
      <section className="panel">
        <Empty title="Organization not found">
          <Link href="/operator">Back to organizations</Link>
        </Empty>
      </section>
    );
  if (!query.data)
    return (
      <div className={styles.stack}>
        <ErrorBox error={query.error} />
        <Button onClick={() => void query.refetch()}>Retry</Button>
      </div>
    );
  const org = query.data;
  const refresh = () => void policy.refetch();
  const open = (state: 'suspended' | 'approved') => {
    refresh();
    setChange(state);
  };
  return (
    <div className={styles.stack}>
      <div className={styles.heading}>
        <div>
          <div className={styles.title}>
            <h2>{org.name}</h2>
            <Badge tone={stateTones[org.state]}>{stateLabels[org.state]}</Badge>
          </div>
          <p className="small muted">
            {org.slug} · created {new Date(org.created_at).toLocaleDateString()}
          </p>
        </div>
        {org.state === 'approved' && (
          <Button className="danger" onClick={() => open('suspended')}>
            Suspend sending
          </Button>
        )}
        {org.state === 'suspended' && (
          <Button className="primary" onClick={() => open('approved')}>
            Resume sending
          </Button>
        )}
        {org.state === 'pending_review' && tab !== 'sending' && (
          <Button className="primary" onClick={() => setTab('sending')}>
            Review for sending
          </Button>
        )}
      </div>
      <ErrorBox error={query.error ?? policy.error} />
      {org.state === 'suspended' && (
        <p className={styles.notice} role="status">
          <strong>Sending is suspended.</strong> {suspensionReason(org.suspension_reason)}
        </p>
      )}
      <div className={`section-tabs ${styles.tabs}`} role="group" aria-label="Organization details">
        {tabs.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={tab === value}
            onClick={() => setTab(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'summary' ? (
        <Summary org={org} />
      ) : tab === 'sending' ? (
        policy.data ? (
          <OperatorPolicy org={id} policy={policy.data} domains={org.domains} refresh={refresh} />
        ) : (
          <PolicyLoading error={policy.error} retry={refresh} />
        )
      ) : (
        <OperatorAudit org={id} />
      )}
      {change && (
        <Modal
          open
          onOpenChange={(open) => !open && setChange(null)}
          pending={saving}
          title={`${change === 'suspended' ? 'Suspend' : 'Resume'} sending for ${org.name}?`}
          description={
            change === 'suspended'
              ? 'New mail is refused and waiting mail is held. Nothing is deleted.'
              : 'New mail is accepted again and held mail goes out.'
          }
        >
          {policy.data ? (
            <ChangeSending
              id={id}
              policy={policy.data}
              checking={policy.isFetching}
              refresh={refresh}
              state={change}
              onSaving={setSaving}
              close={() => setChange(null)}
            />
          ) : (
            <PolicyLoading error={policy.error} retry={refresh} />
          )}
        </Modal>
      )}
    </div>
  );
}

function PolicyLoading({ error, retry }: { error: unknown; retry: () => void }) {
  if (!error) return <Loading />;
  return (
    <div className={styles.stack}>
      <ErrorBox error={error} />
      <Button onClick={retry}>Retry</Button>
    </div>
  );
}

function ChangeSending({
  id,
  policy,
  checking,
  refresh,
  state,
  onSaving,
  close,
}: {
  id: string;
  policy: Policy;
  checking: boolean;
  refresh: () => void;
  state: 'suspended' | 'approved';
  onSaving: (saving: boolean) => void;
  close: () => void;
}) {
  const suspend = state === 'suspended';
  const [opened] = useState(policy);
  const update = useAction(`operator/sending-policies/${id}`, 'PATCH', false, {
    successMessage: suspend ? 'Sending suspended' : 'Sending resumed',
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSaving(true);
        update.mutate(
          {
            state,
            expected_revision: policy.revision,
            reason: new FormData(e.currentTarget).get('reason'),
          },
          {
            onSuccess: close,
            onError: (error) => {
              if (isStale(error)) refresh();
            },
            onSettled: () => onSaving(false),
          },
        );
      }}
    >
      <PolicyMoved before={opened} after={policy} />
      <Field
        label="Reason"
        hint={
          suspend
            ? 'The organization sees this reason in its dashboard. At least 10 characters.'
            : 'Kept in the staff audit trail. At least 10 characters.'
        }
      >
        <textarea name="reason" required minLength={10} maxLength={2000} />
      </Field>
      <ErrorBox
        error={
          isStale(update.error)
            ? 'Nothing was saved, because the policy had changed. Read what changed, then confirm again.'
            : update.error
        }
      />
      <div className="dialog-actions">
        <Button className={suspend ? 'danger' : 'primary'} disabled={update.isPending || checking}>
          {suspend ? 'Suspend sending' : 'Resume sending'}
        </Button>
      </div>
    </form>
  );
}

function Summary({ org }: { org: OrganizationDetail }) {
  const approved = [
    org.transactional_approved ? 'Transactional' : '',
    org.marketing_approved ? 'Marketing' : '',
  ].filter(Boolean);
  const tiles: [string, string, string][] = [
    ['Last 24 hours', count(org.recipients_24h), `of ${count(org.daily_limit)} allowed`],
    ['Last 30 days', count(org.recipients_30d), 'recipients'],
    [
      'Bounce rate',
      org.recipients_30d !== 0 ? percent(org.bounce_rate) : '—',
      `${count(org.bounced_30d)} in 30 days`,
    ],
    [
      'Complaint rate',
      org.recipients_30d !== 0 ? percent(org.complaint_rate) : '—',
      `${count(org.complained_30d)} in 30 days`,
    ],
    ['Approved mail', approved.length ? String(approved.length) : 'None', approved.join(', ')],
  ];
  return (
    <>
      <dl className={styles.tiles}>
        {tiles.map(([label, value, note]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {value}
              <small>{note}</small>
            </dd>
          </div>
        ))}
      </dl>
      {!org.member_list.length && <OwnerMissing org={org} />}
      <Block
        title="Members"
        empty="Nobody has joined yet."
        head={['Member', 'Role', 'Two-factor', 'Joined']}
        rows={org.member_list.map((member) => [
          <>
            <strong>{member.name}</strong>
            <small className="muted block">{member.email}</small>
          </>,
          member.role,
          member.mfa_enabled ? 'On' : 'Off',
          date(member.created_at),
        ])}
      />
      {org.invites.length > 0 && (
        <Block
          title="Open invitations"
          empty=""
          head={['Email', 'Role', 'Expires']}
          rows={org.invites.map((invite) => [
            invite.email,
            invite.role,
            invite.expired ? 'Expired' : date(invite.expires_at),
          ])}
        />
      )}
      <div className={styles.pair}>
        <Block
          title="Environments"
          empty="No environments."
          head={['Environment', 'Delivery']}
          rows={org.environments.map((environment) => [
            environment.name,
            environment.delivery_mode === 'redirect'
              ? `Redirect to ${environment.redirect_to}`
              : environment.delivery_mode === 'capture'
                ? 'Capture (nothing leaves)'
                : 'Live',
          ])}
        />
        <Block
          title="Domains"
          empty="No domains yet."
          head={['Domain', 'State']}
          rows={org.domains.map((domain) => [
            <>
              <strong>{domain.name}</strong>
              <small className="muted block">
                {domain.environment} · checked {date(domain.checked_at)}
              </small>
            </>,
            <Badge key="state" tone={domain.status}>
              {domain.status.replaceAll('_', ' ')}
            </Badge>,
          ])}
        />
      </div>
      <Block
        title="Recent campaigns"
        empty="No campaigns yet."
        head={['Campaign', 'Status', 'Sent', 'Delivered', 'Opened', 'Bounced', 'Complaints']}
        rows={org.campaigns.map((campaign) => [
          <>
            <strong>{campaign.name}</strong>
            <small className="muted block">
              {campaign.environment} · {date(campaign.started_at ?? campaign.created_at)}
            </small>
          </>,
          <Badge key="status">{campaign.status}</Badge>,
          `${count(campaign.sent)} of ${count(campaign.recipients)}`,
          count(campaign.delivered),
          count(campaign.opened),
          count(campaign.bounced),
          count(campaign.complained),
        ])}
      />
      <Block
        title="Recent failures"
        empty={
          org.failures
            ? 'No failed, bounced or reported mail in the last 30 days.'
            : 'Not available right now.'
        }
        head={['Email', 'Result', 'When', 'Error']}
        rows={(org.failures ?? []).map((failure) => [
          <>
            <strong>{failure.subject || '(No subject)'}</strong>
            <small className="muted block">{failure.environment}</small>
          </>,
          <Badge key="status">{failure.status}</Badge>,
          date(failure.updated_at),
          failure.error ?? '—',
        ])}
      />
    </>
  );
}

export function Block({
  title,
  head,
  rows,
  empty,
}: {
  title: string;
  head: string[];
  rows: ReactNode[][];
  empty: string;
}) {
  return (
    <section className={`panel ${styles.block} ${styles.dense}`} aria-label={title}>
      <h2>{title}</h2>
      {rows.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {head.map((label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((cells, row) => (
                <tr key={row}>
                  {cells.map((cell, column) => (
                    <td key={column}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted small">{empty}</p>
      )}
    </section>
  );
}

function OwnerMissing({ org }: { org: OrganizationDetail }) {
  const invite = useAction<OwnerInvite>(
    `operator/organizations/${org.id}/owner-invite`,
    'POST',
    false,
    { successMessage: 'Invitation created' },
  );
  return (
    <section className="panel" aria-label="First owner">
      <h2>Waiting for the first owner</h2>
      <p>Send a new invitation if the first one was lost or expired. Earlier links stop working.</p>
      {invite.data ? (
        <InviteResult invite={invite.data} />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            invite.mutate(Object.fromEntries(new FormData(e.currentTarget)));
          }}
        >
          <Field label="Owner’s email">
            <input
              name="email"
              type="email"
              required
              maxLength={254}
              defaultValue={org.invites[0]?.email ?? ''}
            />
          </Field>
          <ErrorBox error={invite.error} />
          <Button disabled={invite.isPending}>Send a new invitation</Button>
        </form>
      )}
    </section>
  );
}

'use client';
import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { isMissing, useAction, useApi } from '../lib/api';
import { suspensionReason } from '../lib/campaign-home';
import { DomainStatus } from './domain-details';
import { StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Card } from './ds/card';
import { TableTitle } from './ds/data-table';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody, SectionCard, StatRow } from './ds/page-layout';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { Field, Input } from './ds/text-field';
import { roleLabel } from './navigation';
import { OperatorAudit, PolicyMoved } from './operator-audit';
import { OperatorKeys } from './operator-keys';
import { InviteResult, listPlace } from './operator-organizations';
import { Block, isStale, ReasonField, Tile, useReason, Waiting } from './operator-parts';
import { OperatorPolicy, type Policy } from './operator-policy';
import { count, percent, rateLimits, stateLabels, stateTones } from './operator-types';
import type { OrganizationDetail, OwnerInvite } from './operator-types';
import { writeAddress } from './sending-list';
import { DeliveryPill, NotFound, ProblemBanner, When, words } from './sending-parts';
import { focusFirstField } from './first-field';
import styles from './operator.module.css';

type NextState = 'suspended' | 'approved';
const tabs = {
  summary: 'Summary',
  sending: 'Sending policy',
  keys: 'API keys',
  audit: 'Staff actions',
};

export function OperatorOrganization({ id }: { id: string }) {
  const query = useApi<OrganizationDetail>(`operator/organizations/${id}`, 30000);
  const policy = useApi<Policy>(`operator/sending-policies/${id}`);
  const [back] = useState(() => ({ label: 'Organizations', href: listPlace.href }));
  const asked = useSearchParams().get('tab') ?? '';
  const tab = Object.hasOwn(tabs, asked) ? asked : 'summary';
  const setTab = (next: string) => writeAddress('', { tab: next === 'summary' ? '' : next });
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [change, setChange] = useState<NextState>('suspended');
  if (query.isPending)
    return (
      <PageBody>
        <Waiting label="Loading the organization" />
      </PageBody>
    );
  if (!query.data || isMissing(query.error))
    return (
      <PageBody>
        {isMissing(query.error) ? (
          <Card>
            <EmptyState
              headingLevel={2}
              picture={<EmptyPicture name="search" />}
              title="Organization not found"
              action={
                <Button size="sm" variant="outline" href={back.href}>
                  Back to organizations
                </Button>
              }
            >
              It may have been removed, or the address is wrong.
            </EmptyState>
          </Card>
        ) : (
          <NotFound
            title="The organization could not be loaded"
            error={query.error}
            back={back}
            busy={query.isFetching}
            onRetry={() => void query.refetch()}
          />
        )}
      </PageBody>
    );
  const org = query.data;
  const refresh = () => void policy.refetch();
  const ask = (state: NextState) => {
    refresh();
    setChange(state);
    setOpen(true);
  };
  const loading = policy.error ? (
    <ProblemBanner
      title="The sending policy could not be loaded"
      error={policy.error}
      busy={policy.isFetching}
      onRetry={refresh}
    />
  ) : (
    <Waiting label="Loading the sending policy" />
  );
  return (
    <PageBody>
      <PageHeader
        title={org.name}
        status={<StatusPill tone={stateTones[org.state]}>{stateLabels[org.state]}</StatusPill>}
        description={
          <>
            {org.slug} · created <When at={org.created_at} />
          </>
        }
        back={back}
        actions={
          org.state === 'approved'
            ? [{ label: 'Suspend sending', danger: true, onSelect: () => ask('suspended') }]
            : undefined
        }
        primary={
          org.state === 'suspended'
            ? { label: 'Resume sending', onSelect: () => ask('approved') }
            : org.state === 'pending_review' && tab !== 'sending'
              ? { label: 'Review for sending', onSelect: () => setTab('sending') }
              : undefined
        }
      />
      <ProblemBanner
        title="Refresh failed, showing the last results"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
      {org.state === 'suspended' && (
        <Banner tone="red" title="Sending is suspended.">
          {suspensionReason(org.suspension_reason)}
        </Banner>
      )}
      <Tabs value={tab} onValueChange={setTab} className={styles.panel}>
        <TabsList label="Organization details">
          {Object.entries(tabs).map(([value, label]) => (
            <Tab key={value} value={value}>
              {label}
            </Tab>
          ))}
        </TabsList>
        <TabPanel value="summary" className={styles.panel}>
          <Summary org={org} />
        </TabPanel>
        <TabPanel value="sending" className={styles.panel}>
          {policy.data ? (
            <OperatorPolicy org={id} policy={policy.data} domains={org.domains} refresh={refresh} />
          ) : (
            loading
          )}
        </TabPanel>
        <TabPanel value="keys" className={styles.panel}>
          <OperatorKeys
            org={id}
            policy={policy.data}
            checking={policy.isFetching}
            refresh={refresh}
          />
        </TabPanel>
        <TabPanel value="audit" className={styles.panel}>
          <OperatorAudit org={id} />
        </TabPanel>
      </Tabs>
      <Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
        <DialogContent onOpenAutoFocus={focusFirstField}>
          <DialogHeader
            title={`${change === 'suspended' ? 'Suspend' : 'Resume'} sending for ${org.name}?`}
            description={
              change === 'suspended'
                ? 'New mail is refused and waiting mail is held, for every key, campaign and automation of this client. Nothing is deleted.'
                : 'New mail is accepted again and held mail goes out.'
            }
            closeDisabled={saving}
          />
          {policy.data ? (
            <ChangeSending
              id={id}
              policy={policy.data}
              checking={policy.isFetching}
              refresh={refresh}
              state={change}
              onSaving={setSaving}
              close={() => setOpen(false)}
            />
          ) : (
            <DialogBody>{loading}</DialogBody>
          )}
        </DialogContent>
      </Dialog>
    </PageBody>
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
  state: NextState;
  onSaving: (saving: boolean) => void;
  close: () => void;
}) {
  const suspend = state === 'suspended';
  const [opened] = useState(policy);
  const reason = useReason();
  const update = useAction(`operator/sending-policies/${id}`, 'PATCH', false, {
    successMessage: suspend ? 'Sending suspended' : 'Sending resumed',
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (reason.missing() || checking) return;
    onSaving(true);
    update.mutate(
      { state, expected_revision: policy.revision, reason: reason.value },
      {
        onSuccess: close,
        onError: (error) => {
          if (isStale(error)) refresh();
        },
        onSettled: () => onSaving(false),
      },
    );
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogBody>
        <div className={styles.fields}>
          <PolicyMoved before={opened} after={policy} />
          <ReasonField
            label="Reason"
            reason={reason}
            help={
              suspend
                ? 'The organization sees this reason in its dashboard. At least 10 characters.'
                : undefined
            }
          />
          <ProblemBanner
            title={suspend ? 'Sending was not suspended' : 'Sending was not resumed'}
            error={
              isStale(update.error)
                ? 'Nothing was saved, because the policy had changed. Read what changed, then confirm again.'
                : update.error
            }
          />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={update.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button
          type="submit"
          variant={suspend ? 'danger' : 'primary'}
          disabled={checking}
          loading={update.isPending}
        >
          {suspend ? 'Suspend sending' : 'Resume sending'}
        </Button>
      </DialogFooter>
    </form>
  );
}

const campaignTones: Record<string, Tone> = {
  scheduled: 'blue',
  sending: 'blue',
  sent: 'sage',
  completed: 'sage',
  paused: 'amber',
  failed: 'red',
};
const delivery = ({ delivery_mode, redirect_to }: OrganizationDetail['environments'][number]) =>
  delivery_mode === 'redirect'
    ? `Redirect to ${redirect_to}`
    : delivery_mode === 'capture'
      ? 'Capture (nothing leaves)'
      : 'Live';

function Summary({ org }: { org: OrganizationDetail }) {
  const quiet = org.recipients_30d === 0;
  const approved = [
    org.transactional_approved ? 'transactional' : '',
    org.marketing_approved ? 'marketing' : '',
  ].filter(Boolean);
  const above = (rate: number | null, limit: number) => !quiet && rate !== null && rate > limit;
  const rateTile = (label: string, rate: number | null, amount: number | null, limit: number) => (
    <Tile
      label={label}
      value={quiet ? '–' : percent(rate)}
      note={`${count(amount)} in 30 days${above(rate, limit) ? ` · above ${percent(limit)}` : ''}`}
      bad={above(rate, limit)}
    />
  );
  return (
    <>
      <StatRow label="Mail">
        <Tile
          label="Last 24 hours"
          value={count(org.recipients_24h)}
          note={`of ${count(org.daily_limit)} allowed · ${count(org.per_minute_limit)} a minute`}
        />
        <Tile
          label="Last 30 days"
          value={count(org.recipients_30d)}
          note={
            approved.length ? `approved for ${approved.join(' and ')} mail` : 'no approved mail'
          }
        />
        {rateTile('Bounce rate', org.bounce_rate, org.bounced_30d, rateLimits.bounce)}
        {rateTile('Complaint rate', org.complaint_rate, org.complained_30d, rateLimits.complaint)}
      </StatRow>
      {!org.member_list.length && <OwnerMissing org={org} />}
      <Block
        title="Recent failures"
        empty={
          org.failures
            ? 'No failed, bounced or reported mail in the last 30 days.'
            : 'Not available right now.'
        }
        lines={2}
        rows={org.failures ?? []}
        rowId={({ id }) => id}
        columns={[
          {
            id: 'subject',
            header: 'Email',
            cell: ({ subject, environment }) => (
              <TableTitle title={subject || '(No subject)'} detail={environment} />
            ),
          },
          {
            id: 'result',
            header: 'Result',
            kind: 'pill',
            width: 140,
            cell: ({ status }) => <DeliveryPill status={status} />,
          },
          {
            id: 'when',
            header: 'When',
            width: 140,
            cell: ({ updated_at }) => <When at={updated_at} />,
          },
          {
            id: 'error',
            header: 'Error',
            width: 360,
            cell: ({ error }) => (
              <span className={styles.lines}>
                <small>{error ?? '–'}</small>
              </span>
            ),
          },
        ]}
      />
      <div className={styles.pair}>
        <Block
          title="Environments"
          empty="No environments."
          rows={org.environments}
          rowId={({ id }) => id}
          columns={[
            { id: 'name', header: 'Environment', cell: ({ name }) => name },
            { id: 'delivery', header: 'Delivery', width: 220, cell: delivery },
          ]}
        />
        <Block
          title="Domains"
          empty="No domains yet."
          lines={2}
          rows={org.domains}
          rowId={({ id }) => id}
          columns={[
            {
              id: 'name',
              header: 'Domain',
              cell: ({ name, environment, checked_at }) => (
                <TableTitle
                  title={name}
                  detail={
                    <>
                      {environment} · checked <When at={checked_at} />
                    </>
                  }
                />
              ),
            },
            {
              id: 'state',
              header: 'State',
              width: 160,
              cell: ({ status }) => <DomainStatus status={status} />,
            },
          ]}
        />
      </div>
      <Block
        title="Recent campaigns"
        empty="No campaigns yet."
        lines={2}
        rows={org.campaigns}
        rowId={({ id }) => id}
        columns={[
          {
            id: 'name',
            header: 'Campaign',
            cell: ({ name, environment, started_at, created_at }) => (
              <TableTitle
                title={name}
                detail={
                  <>
                    {environment} · <When at={started_at ?? created_at} />
                  </>
                }
              />
            ),
          },
          {
            id: 'status',
            header: 'Status',
            kind: 'pill',
            width: 132,
            cell: ({ status }) => (
              <StatusPill tone={campaignTones[status] ?? 'neutral'}>{words(status)}</StatusPill>
            ),
          },
          {
            id: 'sent',
            header: 'Sent',
            kind: 'number',
            width: 148,
            cell: ({ sent, recipients }) => `${count(sent)} of ${count(recipients)}`,
          },
          ...(['delivered', 'opened', 'bounced', 'complained'] as const).map((result) => ({
            id: result,
            header: words(result),
            kind: 'number' as const,
            width: 112,
            cell: (campaign: OrganizationDetail['campaigns'][number]) => count(campaign[result]),
          })),
        ]}
      />
      <Block
        title="Members"
        empty="Nobody has joined yet."
        lines={2}
        rows={org.member_list}
        rowId={({ id }) => id}
        columns={[
          {
            id: 'name',
            header: 'Member',
            cell: ({ name, email }) => <TableTitle title={name} detail={email} />,
          },
          { id: 'role', header: 'Role', width: 140, cell: ({ role }) => roleLabel(role) },
          {
            id: 'mfa',
            header: 'Two-factor',
            width: 120,
            cell: ({ mfa_enabled }) => (mfa_enabled ? 'On' : 'Off'),
          },
          {
            id: 'joined',
            header: 'Joined',
            width: 140,
            cell: ({ created_at }) => <When at={created_at} />,
          },
        ]}
      />
      {org.invites.length > 0 && (
        <Block
          title="Open invitations"
          empty=""
          rows={org.invites}
          rowId={({ id }) => id}
          columns={[
            { id: 'email', header: 'Email', cell: ({ email }) => email },
            { id: 'role', header: 'Role', width: 140, cell: ({ role }) => roleLabel(role) },
            {
              id: 'expires',
              header: 'Expires',
              width: 140,
              cell: ({ expired, expires_at }) => (expired ? 'Expired' : <When at={expires_at} />),
            },
          ]}
        />
      )}
    </>
  );
}

function OwnerMissing({ org }: { org: OrganizationDetail }) {
  const invite = useAction<OwnerInvite>(
    `operator/organizations/${org.id}/owner-invite`,
    'POST',
    false,
    { successMessage: 'Invitation created' },
  );
  const [email, setEmail] = useState(org.invites[0]?.email ?? '');
  return (
    <SectionCard
      role="region"
      aria-label="First owner"
      title="Waiting for the first owner"
      description="Send a new invitation if the first one was lost or expired. Earlier links stop working."
    >
      {invite.data ? (
        <InviteResult invite={invite.data} />
      ) : (
        <form
          noValidate
          className={styles.ownerForm}
          onSubmit={(event) => {
            event.preventDefault();
            if (email.trim()) invite.mutate({ email: email.trim() });
          }}
        >
          <Field
            label="Owner’s email"
            error={invite.error && <span role="alert">{invite.error.message}</span>}
          >
            <Input
              type="email"
              autoComplete="off"
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <Button
            type="submit"
            variant="outline"
            disabled={!email.trim()}
            loading={invite.isPending}
          >
            Send a new invitation
          </Button>
        </form>
      )}
    </SectionCard>
  );
}

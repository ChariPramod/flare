'use client';
import { useState, type FormEvent } from 'react';
import { useAction, useApi } from '../lib/api';
import { shortMoment } from './campaign-model';
import { CursorPages } from './content-parts';
import { StatusPill } from './ds/badge';
import { Button } from './ds/button';
import { Checkbox } from './ds/checkbox';
import { DataTable, TableTitle } from './ds/data-table';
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
import { PageSection } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { Field } from './ds/text-field';
import { PolicyMoved } from './operator-audit';
import { isStale, ReasonField, useReason } from './operator-parts';
import type { Policy } from './operator-policy';
import type { OrganizationKey } from './operator-types';
import type { CursorPage } from './sending-list';
import { message, ProblemBanner, words } from './sending-parts';
import { accessName, expiryState } from './settings-key-parts';
import styles from './operator.module.css';

const ownDefault = 'default';

function Moment({ at }: { at: string }) {
  return (
    <time dateTime={at} className={styles.number}>
      {shortMoment(at)}
    </time>
  );
}

function KeyState({ expires_at, revoked_at }: OrganizationKey) {
  const expired = expiryState(expires_at, new Date()) === 'expired';
  const ended = revoked_at ?? expires_at;
  return (
    <span className={styles.lines}>
      <StatusPill tone={revoked_at ? 'red' : expired ? 'neutral' : 'sage'}>
        {revoked_at ? 'Revoked' : expired ? 'Expired' : 'Active'}
      </StatusPill>
      {ended && (
        <small>
          {!revoked_at && !expired && 'until '}
          {shortMoment(ended)}
        </small>
      )}
    </span>
  );
}

export function OperatorKeys({
  org,
  policy,
  checking,
  refresh,
}: {
  org: string;
  policy?: Policy;
  checking: boolean;
  refresh: () => void;
}) {
  const [after, setAfter] = useState('');
  const query = useApi<CursorPage<OrganizationKey>>(
    `platform/operator/organizations/${org}/api-keys?limit=25${after ? `&after=${after}` : ''}`,
    undefined,
    true,
  );
  const [chosen, setChosen] = useState<OrganizationKey>();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const rows = query.data?.data ?? [];
  const usual = policy?.default_traffic_class;
  return (
    <PageSection
      title="API keys"
      description="Every key of this organization, newest first. A key itself is never shown: match the start of the key a client gives you."
    >
      {rows.length > 0 && (
        <ProblemBanner
          title="Refresh failed, showing the last results"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      <DataTable
        label="API keys"
        noun="keys"
        lines={2}
        rows={rows}
        rowId={({ id }) => id}
        rowName={({ name }) => name}
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        columns={[
          {
            id: 'name',
            header: 'Key',
            cell: ({ name, prefix, created_at }) => (
              <TableTitle
                title={name}
                detail={
                  <>
                    <span className={styles.number}>{prefix}…</span> · created{' '}
                    <Moment at={created_at} />
                  </>
                }
              />
            ),
          },
          {
            id: 'state',
            header: 'State',
            width: 136,
            cell: (key) => <KeyState {...key} />,
          },
          {
            id: 'environment',
            header: 'Environment',
            width: 128,
            cell: ({ environment }) => environment,
          },
          {
            id: 'last_used',
            header: 'Last used',
            width: 140,
            cell: ({ last_used_at }) => (last_used_at ? <Moment at={last_used_at} /> : 'Never'),
          },
          {
            id: 'access',
            header: 'Access',
            width: 168,
            cell: ({ permission, domain }) => (
              <TableTitle title={accessName(permission)} detail={domain ?? 'All domains'} />
            ),
          },
          {
            id: 'mail',
            header: 'Kind of mail',
            width: 168,
            cell: ({ traffic_class, critical_sending }) => (
              <TableTitle
                title={
                  traffic_class
                    ? `${words(traffic_class)}${critical_sending ? ', critical' : ''}`
                    : 'Organization default'
                }
                detail={
                  traffic_class
                    ? 'Set for this key'
                    : policy && (usual ? words(usual) : 'Each request must say')
                }
              />
            ),
          },
          {
            id: 'actions',
            header: 'Actions',
            kind: 'actions',
            width: 96,
            cell: (key) =>
              !key.revoked_at && (
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={`Change the kind of mail of ${key.name}`}
                  onClick={() => {
                    refresh();
                    setChosen(key);
                    setOpen(true);
                  }}
                >
                  Change
                </Button>
              ),
          },
        ]}
        empty={
          query.error ? (
            <EmptyState
              kind="failure"
              picture={<EmptyPicture name="events" />}
              title="API keys could not be loaded"
              action={
                <Button
                  size="sm"
                  variant="outline"
                  loading={query.isFetching}
                  onClick={() => void query.refetch()}
                >
                  Retry
                </Button>
              }
            >
              {message(query.error)}
            </EmptyState>
          ) : (
            <EmptyState picture={<EmptyPicture name="keys" />} title="No API key yet">
              This organization has not created a key, so none of its applications send through the
              API.
            </EmptyState>
          )
        }
        footer={
          (after || query.data?.has_more) && (
            <CursorPages
              noun="API keys"
              after={after}
              last={rows.at(-1)?.id}
              hasMore={Boolean(query.data?.has_more) && !query.isPlaceholderData}
              onTurn={setAfter}
            />
          )
        }
      />
      <Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
        <DialogContent>
          {chosen && policy ? (
            <KeyMail
              org={org}
              item={chosen}
              policy={policy}
              checking={checking}
              refresh={refresh}
              onSaving={setSaving}
              close={() => setOpen(false)}
            />
          ) : (
            <>
              <DialogHeader title="Change the kind of mail" />
              <DialogBody>
                <EmptyState
                  size="compact"
                  kind="failure"
                  title="The sending policy is not loaded"
                  action={
                    <Button size="sm" variant="outline" loading={checking} onClick={refresh}>
                      Retry
                    </Button>
                  }
                >
                  A key can only be changed together with the current policy.
                </EmptyState>
              </DialogBody>
            </>
          )}
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}

function KeyMail({
  org,
  item,
  policy,
  checking,
  refresh,
  onSaving,
  close,
}: {
  org: string;
  item: OrganizationKey;
  policy: Policy;
  checking: boolean;
  refresh: () => void;
  onSaving: (saving: boolean) => void;
  close: () => void;
}) {
  const [opened] = useState(policy);
  const [traffic, setTraffic] = useState<string>(item.traffic_class ?? ownDefault);
  const [critical, setCritical] = useState(item.critical_sending);
  const reason = useReason();
  const mayBeCritical = policy.trust_tier === 'pareto' && traffic === 'transactional';
  const update = useAction(`operator/organizations/${org}/credentials/${item.id}`, 'PATCH', false, {
    successMessage: 'API key changed',
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (reason.missing() || checking) return;
    onSaving(true);
    update.mutate(
      {
        expected_revision: policy.revision,
        reason: reason.value,
        traffic_class: traffic === ownDefault ? null : traffic,
        critical_sending: critical && mayBeCritical,
      },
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
      <DialogHeader
        title={`Kind of mail for ${item.name}`}
        description={`${item.prefix}… in ${item.environment}. This decides which route its mail takes.`}
        closeDisabled={update.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <PolicyMoved before={opened} after={policy} />
          <Field
            label="Kind of mail"
            help={
              policy.marketing_enabled
                ? undefined
                : 'Marketing needs approval in the sending policy first.'
            }
          >
            <Select value={traffic} onValueChange={setTraffic}>
              <SelectItem value={ownDefault}>Organization default</SelectItem>
              <SelectItem value="transactional">Transactional</SelectItem>
              <SelectItem value="marketing" disabled={!policy.marketing_enabled}>
                Marketing
              </SelectItem>
            </Select>
          </Field>
          <Checkbox
            label="Allow critical sending"
            description="Only for transactional keys of a Pareto tier organization."
            disabled={!mayBeCritical}
            checked={critical && mayBeCritical}
            onCheckedChange={(checked) => setCritical(checked === true)}
          />
          <ReasonField label="Reason" reason={reason} />
          <ProblemBanner
            title="The key was not changed"
            error={
              isStale(update.error)
                ? 'Nothing was saved, because the policy had changed. Read what changed, then save again.'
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
        <Button type="submit" variant="primary" disabled={checking} loading={update.isPending}>
          Save key
        </Button>
      </DialogFooter>
    </form>
  );
}

'use client';
import { Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useAction, useApi } from '../lib/api';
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
import { FieldRow } from './ds/form-layout';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { ReasonField, useReason } from './operator-parts';
import type { MailRoute } from './operator-types';
import { message, ProblemBanner, Quiet, words } from './sending-parts';
import { momentText } from './campaign-model';
import { focusFirstField } from './first-field';
import styles from './operator.module.css';

const list = (value: string) =>
  value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
const keyOf = ({ id, revision }: MailRoute) => `${id}/${revision}`;

export function OperatorRoutePanel() {
  const query = useApi<MailRoute[]>('operator/mail-routes');
  const [editing, setEditing] = useState<{ route?: MailRoute }>({});
  const [formOpen, setFormOpen] = useState(false);
  const [disabling, setDisabling] = useState<MailRoute>();
  const [disableOpen, setDisableOpen] = useState(false);
  const rows = query.data ?? [];
  const latest = new Map<string, number>();
  for (const { id, revision } of rows) latest.set(id, Math.max(revision, latest.get(id) ?? 0));
  const edit = (route?: MailRoute) => {
    setEditing({ route });
    setFormOpen(true);
  };
  return (
    <PageBody>
      <PageHeader
        title="Mail routes"
        description="Which transports and sending IPs carry each kind of mail."
        primary={{
          label: 'New route',
          icon: <Plus size={16} aria-hidden="true" />,
          onSelect: () => edit(),
        }}
      />
      {rows.length > 0 && (
        <ProblemBanner
          title="Refresh failed, showing the last results"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      <section aria-label="Provider route registry" className={styles.fields}>
        <DataTable
          label="Mail routes"
          noun="routes"
          lines={2}
          rows={rows}
          rowId={keyOf}
          rowName={({ name }) => name}
          loading={query.isPending}
          refreshing={query.isFetching && !query.isPending}
          columns={[
            {
              id: 'name',
              header: 'Route',
              cell: ({ id, name, revision }) => (
                <TableTitle title={name} detail={`Revision ${revision} · ${id}`} />
              ),
            },
            {
              id: 'purpose',
              header: 'Purpose',
              width: 150,
              cell: ({ traffic_class, critical, trust_tier }) => (
                <TableTitle
                  title={`${words(traffic_class)}${critical ? ', critical' : ''}`}
                  detail={`${words(trust_tier)} tier`}
                />
              ),
            },
            {
              id: 'status',
              header: 'Status',
              width: 164,
              cell: ({ disabled_at, verified_at }) => (
                <span className={styles.lines}>
                  <StatusPill tone={disabled_at ? 'neutral' : verified_at ? 'sage' : 'amber'}>
                    {disabled_at ? 'Disabled' : verified_at ? 'Verified' : 'Unverified'}
                  </StatusPill>
                  {(disabled_at ?? verified_at) && (
                    <small>{words(momentText((disabled_at ?? verified_at)!))}</small>
                  )}
                </span>
              ),
            },
            {
              id: 'transports',
              header: 'Transports and IPs',
              width: 190,
              cell: ({ transport_instances, physical_ips }) => (
                <TableTitle
                  title={transport_instances.join(', ')}
                  detail={physical_ips.join(', ') || 'No physical IP evidence'}
                />
              ),
            },
            {
              id: 'actions',
              header: 'Actions',
              kind: 'actions',
              width: 172,
              cell: (route) => (
                <span className={styles.rowActions}>
                  {latest.get(route.id) === route.revision && (
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label={`Revise ${route.name}`}
                      onClick={() => edit(route)}
                    >
                      Revise
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="danger-outline"
                    disabled={Boolean(route.disabled_at)}
                    aria-label={`Disable ${route.name} revision ${route.revision}`}
                    onClick={() => {
                      setDisabling(route);
                      setDisableOpen(true);
                    }}
                  >
                    Disable
                  </Button>
                </span>
              ),
            },
          ]}
          empty={
            query.error ? (
              <EmptyState
                kind="failure"
                picture={<EmptyPicture name="events" />}
                title="Mail routes could not be loaded"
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
              <EmptyState
                picture={<EmptyPicture name="domains" />}
                title="No mail route yet"
                action={
                  <Button size="sm" variant="primary" onClick={() => edit()}>
                    Create the first route
                  </Button>
                }
              >
                A client can only be approved for a kind of mail that has a verified route.
              </EmptyState>
            )
          }
        />
        <Quiet>
          Changing a route publishes a new revision; clients stay on the revision you assigned until
          you change their policy. A name alone does not prove that a provider or an IP is isolated.
        </Quiet>
      </section>
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent
          onOpenAutoFocus={focusFirstField}
          size="wide"
          onInteractOutside={(event) => event.preventDefault()}
        >
          <RouteForm existing={editing.route} onDone={() => setFormOpen(false)} />
        </DialogContent>
      </Dialog>
      <Dialog open={disableOpen} onOpenChange={setDisableOpen}>
        <DialogContent onOpenAutoFocus={focusFirstField}>
          {disabling && <DisableRoute route={disabling} onDone={() => setDisableOpen(false)} />}
        </DialogContent>
      </Dialog>
    </PageBody>
  );
}

function RouteForm({ existing, onDone }: { existing?: MailRoute; onDone: () => void }) {
  const create = useAction('operator/mail-routes', 'POST', false, {
    successMessage: existing ? 'Route revision published' : 'Route published',
  });
  const reason = useReason();
  const [checked, setChecked] = useState(false);
  const [draft, setDraft] = useState({
    name: existing?.name ?? '',
    traffic_class: existing?.traffic_class ?? 'transactional',
    trust_tier: existing?.trust_tier ?? 'customer',
    critical: existing?.critical ?? false,
    transports: existing?.transport_instances.join('\n') ?? '',
    ips: existing?.physical_ips.join('\n') ?? '',
    proof: existing?.proof_reference ?? '',
    verified: Boolean(existing?.verified_at),
  });
  const set = (part: Partial<typeof draft>) => setDraft((now) => ({ ...now, ...part }));
  const problems = {
    name: draft.name.trim() ? '' : 'Give the route a name.',
    transports: list(draft.transports).length ? '' : 'Name at least one transport.',
    proof:
      draft.proof.trim() && draft.proof.trim().length < 10 ? 'Write at least 10 characters.' : '',
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (reason.missing() || Object.values(problems).some(Boolean)) return;
    create.mutate(
      {
        ...(existing && { id: existing.id }),
        expected_revision: existing?.revision ?? 0,
        name: draft.name.trim(),
        traffic_class: draft.traffic_class,
        trust_tier: draft.trust_tier,
        critical: draft.critical,
        transport_instances: list(draft.transports),
        physical_ips: list(draft.ips),
        ...(draft.proof.trim() && { proof_reference: draft.proof.trim() }),
        verified: draft.verified,
        reason: reason.value,
      },
      { onSuccess: onDone },
    );
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title={existing ? `Revise ${existing.name}` : 'New mail route'}
        description={
          existing
            ? `This publishes revision ${existing.revision + 1}. Clients keep the revision they have until you change their policy.`
            : 'Its traffic class, trust tier and critical status cannot change later.'
        }
        closeDisabled={create.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <Field label="Provider route name" error={checked && problems.name}>
            <Input
              autoComplete="off"
              maxLength={120}
              value={draft.name}
              onChange={(event) => set({ name: event.target.value })}
            />
          </Field>
          <FieldRow>
            <Field label="Route traffic class">
              <Select
                disabled={Boolean(existing)}
                value={draft.traffic_class}
                onValueChange={(next) => set({ traffic_class: next as MailRoute['traffic_class'] })}
              >
                <SelectItem value="transactional">Transactional</SelectItem>
                <SelectItem value="marketing">Marketing</SelectItem>
              </Select>
            </Field>
            <Field label="Route trust tier">
              <Select
                disabled={Boolean(existing)}
                value={draft.trust_tier}
                onValueChange={(next) => set({ trust_tier: next as MailRoute['trust_tier'] })}
              >
                <SelectItem value="customer">Customer</SelectItem>
                <SelectItem value="pareto">Pareto</SelectItem>
              </Select>
            </Field>
          </FieldRow>
          <Checkbox
            label="Critical Pareto transactional route"
            disabled={Boolean(existing)}
            checked={draft.critical}
            onCheckedChange={(next) => set({ critical: next === true })}
          />
          <FieldRow>
            <Field
              label="Named transport instance IDs"
              help="One per line, exactly as configured. Never credentials."
              error={checked && problems.transports}
            >
              <Textarea
                rows={2}
                value={draft.transports}
                onChange={(event) => set({ transports: event.target.value })}
              />
            </Field>
            <Field
              label="Physical sending IPs"
              help="The provider’s public addresses, one per line."
            >
              <Textarea
                rows={2}
                value={draft.ips}
                onChange={(event) => set({ ips: event.target.value })}
              />
            </Field>
          </FieldRow>
          <Field
            label="Route proof reference"
            help="Where the reviewed provider evidence is kept. No tokens or passwords."
            error={checked && problems.proof}
          >
            <Input
              autoComplete="off"
              maxLength={2000}
              value={draft.proof}
              onChange={(event) => set({ proof: event.target.value })}
            />
          </Field>
          <Checkbox
            label="Physical sending evidence reviewed"
            description="Needed before a client can use this route. Requires the IPs and the proof above."
            checked={draft.verified}
            onCheckedChange={(next) => set({ verified: next === true })}
          />
          <ReasonField label="Route change reason" reason={reason} />
          <ProblemBanner title="The route was not published" error={create.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={create.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={create.isPending}>
          Publish route revision
        </Button>
      </DialogFooter>
    </form>
  );
}

function DisableRoute({ route, onDone }: { route: MailRoute; onDone: () => void }) {
  const disable = useAction(
    `operator/mail-routes/${route.id}/${route.revision}/disable`,
    'POST',
    false,
    { successMessage: 'Route revision disabled' },
  );
  const reason = useReason();
  return (
    <form
      noValidate
      className={styles.dialogForm}
      onSubmit={(event) => {
        event.preventDefault();
        if (!reason.missing()) disable.mutate({ reason: reason.value }, { onSuccess: onDone });
      }}
    >
      <DialogHeader
        title={`Disable ${route.name}, revision ${route.revision}?`}
        description={`${words(route.traffic_class)} mail of every client assigned to this revision is held until you give the client another route. A disabled revision cannot be turned on again.`}
        closeDisabled={disable.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <ReasonField label="Route disable reason" reason={reason} />
          <ProblemBanner title="The route was not disabled" error={disable.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={disable.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="danger" loading={disable.isPending}>
          Disable route revision
        </Button>
      </DialogFooter>
    </form>
  );
}

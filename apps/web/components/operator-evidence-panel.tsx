'use client';
import { useState, type FormEvent } from 'react';
import { useAction, useApi } from '../lib/api';
import { StatusPill } from './ds/badge';
import { Button } from './ds/button';
import { Card } from './ds/card';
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
import { FieldRow, FormCard, FormFooter, FormSection } from './ds/form-layout';
import { PageSection } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { Field, Input } from './ds/text-field';
import { ReasonField, useReason, Waiting } from './operator-parts';
import type { OrganizationDomain } from './operator-types';
import { ProblemBanner, Quiet, When } from './sending-parts';
import { focusFirstField } from './first-field';
import styles from './operator.module.css';

type Evidence = {
  proof_reference: string;
  checked_at: string;
  header_from_domain: string;
  dkim_domain: string;
  dkim_pass: boolean;
  mail_from_domain: string;
  spf_pass: boolean;
  dmarc_pass: boolean;
  ses?: { status: string; behavior_on_mx_failure: string; checked_at: string };
};
type Instance = {
  transport_instance: string;
  instance: { id: string; kind: string } | null;
  evidence: Evidence | null;
  checked_at: string | null;
  revoked_at: string | null;
  readiness: {
    ready: boolean;
    blockers: string[];
    dkim_aligned: boolean | null;
    spf_aligned: boolean | null;
  };
};
type Result = {
  domain: { id: string; name: string; environment: string };
  policy_revision: number;
  evidence: Instance[];
};
const aligned = (value: boolean | null) =>
  value === null ? 'unknown' : value ? 'aligned' : 'not aligned';

export function OperatorEvidencePanel({
  org,
  domains,
}: {
  org: string;
  domains: OrganizationDomain[];
}) {
  const [domain, setDomain] = useState('');
  return (
    <PageSection
      title="Domain transport evidence"
      description="What a trusted receiving mailbox saw for each transport. These records are operator attestations, not automatic checks, and they do not approve sending by themselves."
    >
      {domains.length ? (
        <Card>
          <Field label="Evidence domain">
            <Select value={domain} onValueChange={setDomain} placeholder="Choose a domain">
              {domains.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {`${item.name} · ${item.environment}`}
                </SelectItem>
              ))}
            </Select>
          </Field>
        </Card>
      ) : (
        <Card>
          <Quiet>This organization has no domains yet.</Quiet>
        </Card>
      )}
      {domain && <DomainEvidence key={domain} org={org} domain={domain} />}
    </PageSection>
  );
}

function DomainEvidence({ org, domain }: { org: string; domain: string }) {
  const path = `operator/organizations/${org}/domains/${domain}/evidence`;
  const query = useApi<Result>(path);
  const [instance, setInstance] = useState('');
  const [revoking, setRevoking] = useState<Instance>();
  const [open, setOpen] = useState(false);
  if (query.isPending) return <Waiting label="Loading domain evidence" />;
  if (query.error || !query.data)
    return (
      <ProblemBanner
        title="Domain evidence could not be loaded"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  const data = query.data;
  const configured = data.evidence.filter((row) => row.instance);
  const selected = configured.find((row) => row.transport_instance === instance);
  if (!data.evidence.length)
    return (
      <Card>
        <Quiet>No real named transport instances are configured.</Quiet>
      </Card>
    );
  return (
    <>
      <DataTable
        label={`Evidence for ${data.domain.name}`}
        lines={2}
        rows={data.evidence}
        rowId={(row) => row.transport_instance}
        columns={[
          {
            id: 'transport',
            header: 'Transport',
            cell: (row) => (
              <TableTitle
                title={row.transport_instance}
                detail={row.instance?.kind ?? 'Not configured'}
              />
            ),
          },
          {
            id: 'gate',
            header: 'Evidence gate',
            width: 230,
            cell: (row) => (
              <span className={styles.lines}>
                <StatusPill tone={row.revoked_at ? 'red' : row.readiness.ready ? 'sage' : 'amber'}>
                  {row.revoked_at ? 'Revoked' : row.readiness.ready ? 'Evidence passes' : 'Blocked'}
                </StatusPill>
                {row.readiness.blockers.map((blocker) => (
                  <small key={blocker}>{blocker.replaceAll('_', ' ')}</small>
                ))}
              </span>
            ),
          },
          {
            id: 'review',
            header: 'Last review',
            width: 340,
            cell: (row) =>
              row.evidence ? (
                <span className={styles.lines}>
                  <When at={row.checked_at} />
                  <small>
                    DKIM {aligned(row.readiness.dkim_aligned)} · SPF{' '}
                    {aligned(row.readiness.spf_aligned)}
                  </small>
                  <small>{row.evidence.proof_reference}</small>
                  {row.evidence.ses && (
                    <small>
                      SES probe: {row.evidence.ses.status} ·{' '}
                      {row.evidence.ses.behavior_on_mx_failure}
                    </small>
                  )}
                </span>
              ) : (
                'Never reviewed'
              ),
          },
          {
            id: 'revoke',
            header: 'Revoke',
            kind: 'actions',
            width: 104,
            cell: (row) => (
              <Button
                size="xs"
                variant="danger-outline"
                disabled={!row.evidence || Boolean(row.revoked_at)}
                aria-label={`Revoke evidence for ${row.transport_instance}`}
                onClick={() => {
                  setRevoking(row);
                  setOpen(true);
                }}
              >
                Revoke
              </Button>
            ),
          },
        ]}
      />
      <Quiet>
        Production rules apply even when you prepare a Development domain. Evidence was read at
        policy revision {data.policy_revision}.
      </Quiet>
      <Card>
        <Field label="Evidence transport instance" help="Choose one to record what you saw.">
          <Select
            value={instance}
            onValueChange={setInstance}
            placeholder="Choose a configured transport"
          >
            {configured.map((row) => (
              <SelectItem key={row.transport_instance} value={row.transport_instance}>
                {`${row.transport_instance} · ${row.instance!.kind}`}
              </SelectItem>
            ))}
          </Select>
        </Field>
      </Card>
      {selected && (
        <EvidenceForm
          key={`${instance}/${data.policy_revision}`}
          path={path}
          data={data}
          row={selected}
        />
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent onOpenAutoFocus={focusFirstField}>
          {revoking && (
            <RevokeEvidence
              path={path}
              revision={data.policy_revision}
              row={revoking}
              domain={data.domain.name}
              onDone={() => setOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

const methods = ['dkim', 'spf', 'dmarc'] as const;

function EvidenceForm({ path, data, row }: { path: string; data: Result; row: Instance }) {
  const update = useAction(path, 'POST', false, { successMessage: 'Domain evidence recorded' });
  const reason = useReason();
  const [checked, setChecked] = useState(false);
  const [draft, setDraft] = useState({
    proof: row.evidence?.proof_reference ?? '',
    at: '',
    dkim: row.evidence?.dkim_domain ?? '',
    mailFrom: row.evidence?.mail_from_domain ?? '',
  });
  const [passes, setPasses] = useState({ dkim: false, spf: false, dmarc: false });
  const set = (part: Partial<typeof draft>) => setDraft((now) => ({ ...now, ...part }));
  const missing = (value: string, problem: string) => (checked && !value.trim() ? problem : '');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (reason.missing() || Object.values(draft).some((value) => !value.trim())) return;
    update.mutate({
      expected_revision: data.policy_revision,
      reason: reason.value,
      evidence: {
        kind: 'received_headers',
        provenance: 'operator_attested_receiver_headers',
        transport_instance: row.transport_instance,
        proof_reference: draft.proof.trim(),
        checked_at: new Date(draft.at).toISOString(),
        header_from_domain: data.domain.name,
        dkim_domain: draft.dkim.trim(),
        mail_from_domain: draft.mailFrom.trim(),
        dkim_pass: passes.dkim,
        spf_pass: passes.spf,
        dmarc_pass: passes.dmarc,
      },
    });
  };
  return (
    <FormCard aria-label="Record received-header evidence" onSubmit={submit}>
      <FormSection
        title="Record received-header evidence"
        description={`The Header From must be ${data.domain.name}. Record public domains and results only: no complete headers, message bodies or credentials.${
          row.instance?.kind === 'ses'
            ? ' Saving also reads this identity’s settings from SES with the transport’s own credentials.'
            : ''
        }`}
      >
        <Field
          label="Received evidence reference"
          error={missing(draft.proof, 'Say where the evidence is kept.')}
        >
          <Input
            autoComplete="off"
            maxLength={1024}
            value={draft.proof}
            onChange={(event) => set({ proof: event.target.value })}
          />
        </Field>
        <Field
          label="Evidence observation time"
          help="When the receiver saw the results, in your time zone. Old or future times are refused."
          error={missing(draft.at, 'Choose a day and time.')}
        >
          <Input
            type="datetime-local"
            value={draft.at}
            onChange={(event) => set({ at: event.target.value })}
          />
        </Field>
        <FieldRow>
          <Field
            label="Observed DKIM signing domain"
            error={missing(draft.dkim, 'Enter the domain.')}
          >
            <Input
              mono
              autoComplete="off"
              value={draft.dkim}
              onChange={(event) => set({ dkim: event.target.value })}
            />
          </Field>
          <Field
            label="Observed envelope MAIL FROM domain"
            error={missing(draft.mailFrom, 'Enter the domain.')}
          >
            <Input
              mono
              autoComplete="off"
              value={draft.mailFrom}
              onChange={(event) => set({ mailFrom: event.target.value })}
            />
          </Field>
        </FieldRow>
        <div className={styles.checks}>
          {methods.map((method) => (
            <Checkbox
              key={method}
              label={`Trusted receiver reports ${method.toUpperCase()} pass`}
              checked={passes[method]}
              onCheckedChange={(next) => setPasses((now) => ({ ...now, [method]: next === true }))}
            />
          ))}
        </div>
        <ReasonField label="Evidence review reason" reason={reason} />
        <ProblemBanner title="The evidence was not recorded" error={update.error} />
      </FormSection>
      <FormFooter>
        <Button type="submit" variant="primary" loading={update.isPending}>
          Record domain evidence
        </Button>
      </FormFooter>
    </FormCard>
  );
}

function RevokeEvidence({
  path,
  revision,
  row,
  domain,
  onDone,
}: {
  path: string;
  revision: number;
  row: Instance;
  domain: string;
  onDone: () => void;
}) {
  const revoke = useAction(
    `${path}/${encodeURIComponent(row.transport_instance)}/revoke`,
    'POST',
    false,
    { successMessage: 'Domain evidence revoked' },
  );
  const reason = useReason();
  return (
    <form
      noValidate
      className={styles.dialogForm}
      onSubmit={(event) => {
        event.preventDefault();
        if (!reason.missing())
          revoke.mutate(
            { expected_revision: revision, reason: reason.value },
            { onSuccess: onDone },
          );
      }}
    >
      <DialogHeader
        title="Revoke this evidence?"
        description={`Production mail from ${domain} through ${row.transport_instance} is held until someone records fresh evidence.`}
        closeDisabled={revoke.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <ReasonField label="Evidence revocation reason" reason={reason} />
          <ProblemBanner title="The evidence was not revoked" error={revoke.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={revoke.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="danger" loading={revoke.isPending}>
          Revoke domain evidence
        </Button>
      </DialogFooter>
    </form>
  );
}

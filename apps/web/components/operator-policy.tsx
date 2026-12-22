'use client';
import { useState, type FormEvent } from 'react';
import { useAction, useApi } from '../lib/api';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Checkbox } from './ds/checkbox';
import { FieldRow, FormCard, FormFooter, FormSection } from './ds/form-layout';
import { NumberField } from './ds/number-field';
import { Select, SelectItem } from './ds/select';
import { Field, Input } from './ds/text-field';
import { PolicyMoved } from './operator-audit';
import { OperatorEvidencePanel } from './operator-evidence-panel';
import { isStale, ReasonField, useReason, type Reason } from './operator-parts';
import { count, stateLabels } from './operator-types';
import type { MailRoute, OrganizationDomain, SendingState } from './operator-types';
import { ProblemBanner, words } from './sending-parts';
import styles from './operator.module.css';

type Purpose = 'transactional' | 'marketing' | 'critical';
type TrafficClass = 'transactional' | 'marketing';
type Binding = { id: string; revision: number };
export type Policy = {
  org_id: string;
  name: string;
  state: SendingState;
  revision: number;
  daily_limit: number;
  per_minute_limit: number;
  complaint_threshold: number;
  hard_bounce_rate: number;
  hard_bounce_min: number;
  marketing_enabled: boolean;
  default_traffic_class: TrafficClass | null;
  trust_tier: 'customer' | 'pareto';
  route_bindings: Record<string, Binding>;
  usage: { reserved: number; sent_24h: number };
  feedback: {
    recipients_24h: number;
    hard_bounces: number;
    complaints: number;
    unknown: number;
    latest_at: string | null;
  };
};
type Outcome = { onSuccess: () => void; onError: (error: unknown) => void };

const purposes: Purpose[] = ['transactional', 'marketing', 'critical'];
const none = 'none';
const editable = [
  'state',
  'daily_limit',
  'per_minute_limit',
  'complaint_threshold',
  'hard_bounce_rate',
  'hard_bounce_min',
  'marketing_enabled',
  'default_traffic_class',
  'trust_tier',
] as const;
type Values = Pick<Policy, (typeof editable)[number]>;

export function OperatorPolicy({
  org,
  policy,
  domains,
  refresh,
}: {
  org: string;
  policy: Policy;
  domains: OrganizationDomain[];
  refresh: () => void;
}) {
  const [refused, setRefused] = useState<Policy>();
  const outcome: Outcome = {
    onSuccess: () => setRefused(undefined),
    onError: (error) => {
      if (!isStale(error)) return;
      setRefused(policy);
      refresh();
    },
  };
  const update = useAction(`operator/sending-policies/${org}`, 'PATCH', false, {
    successMessage: 'Sending policy saved',
  });
  const reason = useReason();
  const { usage, feedback } = policy;
  return (
    <>
      {refused && <PolicyMoved before={refused} after={policy} />}
      <ul aria-label="Use in the last 24 hours" className={styles.usage}>
        <li>
          <b>{count(usage.sent_24h)}</b> accepted in 24 hours
        </li>
        <li>
          <b>{count(usage.reserved)}</b> reserved
        </li>
        <li>
          <b>{count(feedback.hard_bounces)}</b> hard bounces
        </li>
        <li>
          <b>{count(feedback.complaints)}</b> complaints
        </li>
        <li>
          <b>{count(feedback.unknown)}</b> unknown outcomes, from {count(feedback.recipients_24h)}{' '}
          recipients
        </li>
      </ul>
      <PolicyForm
        key={policy.revision}
        policy={policy}
        reason={reason}
        error={update.error}
        saving={update.isPending}
        onSave={(changes) =>
          update.mutate(
            { ...changes, expected_revision: policy.revision, reason: reason.value },
            {
              ...outcome,
              onSuccess: () => {
                outcome.onSuccess();
                reason.change('');
              },
            },
          )
        }
      />
      <CredentialForm org={org} revision={policy.revision} outcome={outcome} />
      <RestoreForm org={org} revision={policy.revision} outcome={outcome} />
      <OperatorEvidencePanel org={org} domains={domains} />
    </>
  );
}

const bindingKey = (binding?: Binding) => (binding ? `${binding.id}/${binding.revision}` : none);

function PolicyForm({
  policy,
  reason,
  error,
  saving,
  onSave,
}: {
  policy: Policy;
  reason: Reason;
  error: unknown;
  saving: boolean;
  onSave: (changes: object) => void;
}) {
  const routes = useApi<MailRoute[]>('operator/mail-routes');
  const saved = Object.fromEntries(
    editable.map((key) => [
      key,
      key === 'hard_bounce_rate' ? Number(policy.hard_bounce_rate) : policy[key],
    ]),
  ) as Values;
  const [values, setValues] = useState<Values>(saved);
  const [bound, setBound] = useState<Record<string, string>>(() =>
    Object.fromEntries(purposes.map((name) => [name, bindingKey(policy.route_bindings[name])])),
  );
  const [untouched, setUntouched] = useState(false);
  const set = (part: Partial<Values>) => {
    setUntouched(false);
    setValues((now) => ({ ...now, ...part }));
  };
  const number = (key: keyof Values, scale = 1) => ({
    value: Math.round(Number(values[key]) * scale * 1000) / 1000,
    onValueChange: (next: number | null) => {
      if (next !== null) set({ [key]: Math.round((next / scale) * 1e6) / 1e6 });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const changes: Record<string, unknown> = Object.fromEntries(
      editable.filter((key) => values[key] !== saved[key]).map((key) => [key, values[key]]),
    );
    if (purposes.some((name) => bound[name] !== bindingKey(policy.route_bindings[name])))
      changes.route_bindings = Object.fromEntries(
        purposes
          .filter((name) => bound[name] !== none)
          .map((name) => {
            const [id, revision] = bound[name]!.split('/');
            return [name, { id, revision: Number(revision) }];
          }),
      );
    if (!Object.keys(changes).length) return setUntouched(true);
    if (!reason.missing()) onSave(changes);
  };
  const stops = values.state !== 'approved' && policy.state === 'approved';
  return (
    <FormCard aria-label="Sending policy" onSubmit={submit}>
      <FormSection
        title="Sending"
        description="Whether this client may send, and what kind of mail."
      >
        <Field label="Sending state">
          <Select
            value={values.state}
            onValueChange={(state) => set({ state: state as SendingState })}
          >
            {Object.entries(stateLabels).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </Select>
        </Field>
        {stops && (
          <Banner tone="amber" title="Saving stops this client’s mail">
            New mail is refused and waiting mail is held. Nothing is deleted.
          </Banner>
        )}
        <Checkbox
          label="Allow marketing sends"
          description="Campaigns need this and a marketing route."
          checked={values.marketing_enabled}
          onCheckedChange={(checked) => set({ marketing_enabled: checked === true })}
        />
        <FieldRow>
          <Field label="Default traffic class" help="Used when a request does not say.">
            <Select
              value={values.default_traffic_class ?? none}
              onValueChange={(next) =>
                set({ default_traffic_class: next === none ? null : (next as TrafficClass) })
              }
            >
              <SelectItem value={none}>Require explicit classification</SelectItem>
              <SelectItem value="transactional">Transactional</SelectItem>
              <SelectItem value="marketing">Marketing</SelectItem>
            </Select>
          </Field>
          <Field label="Trust tier">
            <Select
              value={values.trust_tier}
              onValueChange={(next) => set({ trust_tier: next as Policy['trust_tier'] })}
            >
              <SelectItem value="customer">Customer</SelectItem>
              <SelectItem value="pareto">Pareto</SelectItem>
            </Select>
          </Field>
        </FieldRow>
      </FormSection>
      <FormSection
        title="Limits"
        description="Above the daily limit, new mail is refused. Above the minute limit, it waits its turn."
      >
        <FieldRow>
          <Field label="Daily recipient limit">
            <NumberField min={1} max={1000000} {...number('daily_limit')} />
          </Field>
          <Field label="Recipients per minute">
            <NumberField min={1} max={10000} {...number('per_minute_limit')} />
          </Field>
        </FieldRow>
      </FormSection>
      <FormSection
        title="Automatic suspension"
        description="Flare suspends sending by itself when feedback from the last 24 hours reaches one of these."
      >
        <Field label="Complaint threshold">
          <NumberField min={1} max={100} {...number('complaint_threshold')} />
        </Field>
        <FieldRow>
          <Field label="Hard bounce rate threshold">
            <NumberField
              min={0}
              max={100}
              step={0.1}
              unit="%"
              {...number('hard_bounce_rate', 100)}
            />
          </Field>
          <Field label="Minimum hard bounce sample" help="Recipients before the rate counts.">
            <NumberField min={1} max={10000} {...number('hard_bounce_min')} />
          </Field>
        </FieldRow>
      </FormSection>
      <FormSection
        title="Mail routes"
        description="Each kind of mail needs its own route. Only verified, active routes of the matching kind and trust tier can be assigned."
      >
        <ProblemBanner
          title="Routes could not be loaded"
          error={routes.error}
          busy={routes.isFetching}
          onRetry={() => void routes.refetch()}
        />
        {purposes.map((purpose) => (
          <RouteField
            key={purpose}
            purpose={purpose}
            routes={routes.data}
            binding={policy.route_bindings[purpose]}
            value={bound[purpose]!}
            onChange={(next) => {
              setUntouched(false);
              setBound((now) => ({ ...now, [purpose]: next }));
            }}
          />
        ))}
      </FormSection>
      <FormSection title="Why" description="Every change to this policy keeps its reason.">
        <ReasonField
          label="Policy change reason"
          reason={reason}
          help={
            policy.state === 'suspended'
              ? 'At least 10 characters. While sending stays suspended, the organization sees it.'
              : 'At least 10 characters. If you suspend sending, the organization sees it.'
          }
        />
        <ProblemBanner title="The policy was not saved" error={error} />
      </FormSection>
      <FormFooter
        note={
          <span role={untouched ? 'status' : undefined}>
            {untouched ? 'Nothing changed yet.' : `Revision ${policy.revision}`}
          </span>
        }
      >
        <Button type="submit" variant="primary" loading={saving}>
          Save sending policy
        </Button>
      </FormFooter>
    </FormCard>
  );
}

function RouteField({
  purpose,
  routes,
  binding,
  value,
  onChange,
}: {
  purpose: Purpose;
  routes?: MailRoute[];
  binding?: Binding;
  value: string;
  onChange: (value: string) => void;
}) {
  const bound = bindingKey(binding);
  const options = (routes ?? []).filter(
    (route) =>
      !route.disabled_at &&
      route.verified_at &&
      route.critical === (purpose === 'critical') &&
      route.traffic_class === (purpose === 'marketing' ? 'marketing' : 'transactional'),
  );
  const known = options.some((route) => bindingKey(route) === bound);
  const current = routes?.find((route) => bindingKey(route) === bound);
  return (
    <Field label={`${words(purpose)} route`}>
      <Select value={value} onValueChange={onChange}>
        <SelectItem value={none}>No route</SelectItem>
        {binding && !known && (
          <SelectItem value={bound}>
            {routes
              ? `${current?.name ?? binding.id} · revision ${binding.revision} · not active`
              : 'Loading the route…'}
          </SelectItem>
        )}
        {options.map((route) => (
          <SelectItem key={bindingKey(route)} value={bindingKey(route)}>
            {`${route.name} · revision ${route.revision} · ${route.trust_tier}`}
          </SelectItem>
        ))}
      </Select>
    </Field>
  );
}

function CredentialForm({
  org,
  revision,
  outcome,
}: {
  org: string;
  revision: number;
  outcome: Outcome;
}) {
  const [id, setId] = useState('');
  const [traffic, setTraffic] = useState(none);
  const [critical, setCritical] = useState(false);
  const reason = useReason();
  const update = useAction(
    `operator/organizations/${org}/credentials/${encodeURIComponent(id.trim())}`,
    'PATCH',
    false,
    { successMessage: 'API key permissions saved' },
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (reason.missing()) return;
    update.mutate(
      {
        expected_revision: revision,
        reason: reason.value,
        traffic_class: traffic === none ? null : traffic,
        critical_sending: critical,
      },
      {
        ...outcome,
        onSuccess: () => {
          outcome.onSuccess();
          reason.change('');
        },
      },
    );
  };
  return (
    <FormCard aria-label="Credential sending permissions" onSubmit={submit}>
      <FormSection
        title="API key sending permissions"
        description="Bind one of this client’s API keys to a kind of mail. Critical sending is only for approved Pareto keys."
      >
        <FieldRow>
          <Field
            label="API key ID"
            help="The ID, not the key itself. Never ask a client for a key."
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              value={id}
              onChange={(event) => setId(event.target.value)}
            />
          </Field>
          <Field label="Credential traffic class">
            <Select value={traffic} onValueChange={setTraffic}>
              <SelectItem value={none}>Use organization default</SelectItem>
              <SelectItem value="transactional">Transactional</SelectItem>
              <SelectItem value="marketing">Marketing</SelectItem>
            </Select>
          </Field>
        </FieldRow>
        <Checkbox
          label="Allow critical transactional sending"
          checked={critical}
          onCheckedChange={(checked) => setCritical(checked === true)}
        />
        <ReasonField label="Credential change reason" reason={reason} />
        <ProblemBanner title="The key was not changed" error={update.error} />
      </FormSection>
      <FormFooter>
        <Button type="submit" variant="outline" disabled={!id.trim()} loading={update.isPending}>
          Update credential permissions
        </Button>
      </FormFooter>
    </FormCard>
  );
}

function RestoreForm({
  org,
  revision,
  outcome,
}: {
  org: string;
  revision: number;
  outcome: Outcome;
}) {
  const [email, setEmail] = useState('');
  const reason = useReason();
  const restore = useAction(`operator/sending-policies/${org}/restore-suppression`, 'POST', false, {
    successMessage: 'Address restored',
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (reason.missing()) return;
    restore.mutate(
      { email: email.trim(), reason: reason.value, expected_revision: revision },
      {
        ...outcome,
        onSuccess: () => {
          outcome.onSuccess();
          setEmail('');
          reason.change('');
        },
      },
    );
  };
  return (
    <FormCard aria-label="Restore a protected suppression" onSubmit={submit}>
      <FormSection
        title="Restore a blocked address"
        description="Mail to it starts again. Only do this after reading the provider’s feedback and writing down why sending may resume."
      >
        <Field label="Suppressed email">
          <Input
            type="email"
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <ReasonField label="Restoration reason" reason={reason} />
        <ProblemBanner title="The address was not restored" error={restore.error} />
      </FormSection>
      <FormFooter>
        <Button
          type="submit"
          variant="outline"
          disabled={!email.trim()}
          loading={restore.isPending}
        >
          Restore suppression
        </Button>
      </FormFooter>
    </FormCard>
  );
}

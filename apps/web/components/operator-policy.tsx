'use client';
import { useState } from 'react';
import { ApiError, useAction, useApi } from '../lib/api';
import { PolicyMoved } from './operator-audit';
import { Button, ErrorBox, Field } from './ui';
import { OperatorEvidencePanel } from './operator-evidence-panel';
import { stateLabels } from './operator-types';
import type { MailRoute, OrganizationDomain, SendingState } from './operator-types';
import styles from './operator.module.css';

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
  default_traffic_class: 'transactional' | 'marketing' | null;
  trust_tier: 'customer' | 'pareto';
  route_bindings: Record<string, { id: string; revision: number }>;
  usage: { reserved: number; sent_24h: number };
  feedback: {
    recipients_24h: number;
    hard_bounces: number;
    complaints: number;
    unknown: number;
    latest_at: string | null;
  };
};

export const isStale = (error: unknown) => error instanceof ApiError && error.status === 409;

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
  const outcome = {
    onSuccess: () => setRefused(undefined),
    onError: (error: unknown) => {
      if (!isStale(error)) return;
      setRefused(policy);
      refresh();
    },
  };
  const update = useAction(`operator/sending-policies/${org}`, 'PATCH');
  const restore = useAction(`operator/sending-policies/${org}/restore-suppression`);
  const [credentialId, setCredentialId] = useState('');
  const credential = useAction(
    `operator/organizations/${org}/credentials/${encodeURIComponent(credentialId)}`,
    'PATCH',
  );
  const routes = useApi<MailRoute[]>('operator/mail-routes');
  return (
    <div className="stack">
      {refused && <PolicyMoved before={refused} after={policy} />}
      <section className="panel">
        <h2>Sending policy</h2>
        <p>Revision {policy.revision}</p>
        <p>
          Accepted recipients in 24 hours: {policy.usage.sent_24h}. Reserved capacity:{' '}
          {policy.usage.reserved}.
        </p>
        <p>
          Feedback: {policy.feedback.hard_bounces} hard bounces, {policy.feedback.complaints}{' '}
          complaints, {policy.feedback.unknown} unknown outcomes from{' '}
          {policy.feedback.recipients_24h} recipients.
        </p>
        <form
          key={policy.revision}
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const route_bindings: Record<string, { id: string; revision: number }> = {};
            for (const name of ['transactional', 'marketing', 'critical']) {
              const [id, revision] = String(form.get(`${name}_route`) ?? '').split('/');
              if (id) route_bindings[name] = { id, revision: Number(revision) };
            }
            const values = {
              state: form.get('state'),
              daily_limit: Number(form.get('daily_limit')),
              per_minute_limit: Number(form.get('per_minute_limit')),
              complaint_threshold: Number(form.get('complaint_threshold')),
              hard_bounce_rate: Number(form.get('hard_bounce_rate')),
              hard_bounce_min: Number(form.get('hard_bounce_min')),
              marketing_enabled: form.has('marketing_enabled'),
              default_traffic_class: form.get('default_traffic_class') || null,
              trust_tier: form.get('trust_tier'),
            };
            // Keep unchanged route grants out of unrelated policy updates. A disabled
            // binding must not prevent an operator from suspending the organization.
            const changes = Object.fromEntries(
              Object.entries(values).filter(
                ([key, value]) => value !== policy[key as keyof Policy],
              ),
            );
            const sameBindings =
              Object.keys(route_bindings).length === Object.keys(policy.route_bindings).length &&
              Object.entries(route_bindings).every(
                ([purpose, binding]) =>
                  policy.route_bindings[purpose]?.id === binding.id &&
                  policy.route_bindings[purpose]?.revision === binding.revision,
              );
            update.mutate(
              {
                ...changes,
                ...(!sameBindings ? { route_bindings } : {}),
                expected_revision: policy.revision,
                reason: form.get('reason'),
              },
              outcome,
            );
          }}
        >
          <div className="form-grid">
            <Field label="Sending state">
              <select name="state" defaultValue={policy.state}>
                {Object.entries(stateLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Daily recipient limit">
              <input
                name="daily_limit"
                type="number"
                min={1}
                max={1000000}
                defaultValue={policy.daily_limit}
                required
              />
            </Field>
            <Field label="Recipients per minute">
              <input
                name="per_minute_limit"
                type="number"
                min={1}
                max={10000}
                defaultValue={policy.per_minute_limit}
                required
              />
            </Field>
            <Field label="Complaint threshold">
              <input
                name="complaint_threshold"
                type="number"
                min={1}
                max={100}
                defaultValue={policy.complaint_threshold}
                required
              />
            </Field>
            <Field label="Hard bounce rate threshold">
              <input
                name="hard_bounce_rate"
                type="number"
                min={0}
                max={1}
                step={0.001}
                defaultValue={policy.hard_bounce_rate}
                required
              />
            </Field>
            <Field label="Minimum hard bounce sample">
              <input
                name="hard_bounce_min"
                type="number"
                min={1}
                max={10000}
                defaultValue={policy.hard_bounce_min}
                required
              />
            </Field>
            <Field label="Trust tier">
              <select name="trust_tier" defaultValue={policy.trust_tier}>
                <option value="customer">Customer</option>
                <option value="pareto">Pareto</option>
              </select>
            </Field>
            <Field label="Default traffic class">
              <select
                name="default_traffic_class"
                defaultValue={policy.default_traffic_class ?? ''}
              >
                <option value="">Require explicit classification</option>
                <option value="transactional">Transactional</option>
                <option value="marketing">Marketing</option>
              </select>
            </Field>
          </div>
          <label className="check">
            <input
              type="checkbox"
              name="marketing_enabled"
              defaultChecked={policy.marketing_enabled}
            />{' '}
            Allow marketing sends
          </label>
          <h3>Mail routes</h3>
          <p className="muted">
            Each kind of mail needs its own route. Only verified, active routes of the matching kind
            and trust tier can be assigned.
          </p>
          <ErrorBox error={routes.error} />
          <div className={styles.routeFields}>
            {(['transactional', 'marketing', 'critical'] as const).map((purpose) => (
              <RouteField
                key={purpose}
                purpose={purpose}
                routes={routes.data}
                binding={policy.route_bindings[purpose]}
              />
            ))}
          </div>
          <Field
            label="Policy change reason"
            hint={
              policy.state === 'suspended'
                ? 'At least 10 characters. While sending stays suspended, the organization sees it.'
                : 'At least 10 characters. If you suspend sending, the organization sees it.'
            }
          >
            <textarea name="reason" required minLength={10} maxLength={2000} />
          </Field>
          <ErrorBox error={update.error} />
          <Button className="primary" disabled={update.isPending}>
            Save sending policy
          </Button>
        </form>
      </section>
      <section className="panel">
        <h2>Credential sending permissions</h2>
        <p>
          Bind an existing API key to a traffic class. Critical sending is reserved for explicitly
          approved Pareto credentials.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            credential.mutate(
              {
                expected_revision: policy.revision,
                reason: form.get('reason'),
                traffic_class: form.get('traffic_class') || null,
                critical_sending: form.has('critical_sending'),
              },
              outcome,
            );
          }}
        >
          <Field label="API key ID">
            <input
              value={credentialId}
              onChange={(e) => setCredentialId(e.target.value)}
              required
            />
          </Field>
          <Field label="Credential traffic class">
            <select name="traffic_class">
              <option value="">Use organization default</option>
              <option value="transactional">Transactional</option>
              <option value="marketing">Marketing</option>
            </select>
          </Field>
          <label className="check">
            <input type="checkbox" name="critical_sending" /> Allow critical transactional sending
          </label>
          <Field label="Credential change reason">
            <textarea name="reason" required minLength={10} maxLength={2000} />
          </Field>
          <ErrorBox error={credential.error} />
          <Button disabled={credential.isPending}>Update credential permissions</Button>
        </form>
      </section>
      <section className="panel">
        <h2>Restore a protected suppression</h2>
        <p>Use only after reviewing provider feedback and documenting why sending may resume.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            restore.mutate(
              {
                ...Object.fromEntries(new FormData(e.currentTarget)),
                expected_revision: policy.revision,
              },
              outcome,
            );
          }}
        >
          <Field label="Suppressed email">
            <input type="email" name="email" required />
          </Field>
          <Field label="Restoration reason">
            <textarea name="reason" required minLength={10} maxLength={2000} />
          </Field>
          <ErrorBox error={restore.error} />
          <Button disabled={restore.isPending}>Restore suppression</Button>
        </form>
      </section>
      <OperatorEvidencePanel org={org} domains={domains} />
    </div>
  );
}

function RouteField({
  purpose,
  routes,
  binding,
}: {
  purpose: 'transactional' | 'marketing' | 'critical';
  routes?: MailRoute[];
  binding?: { id: string; revision: number };
}) {
  const bound = binding ? `${binding.id}/${binding.revision}` : '';
  const [value, setValue] = useState(bound);
  const options = (routes ?? []).filter(
    (route) =>
      !route.disabled_at &&
      route.verified_at &&
      route.critical === (purpose === 'critical') &&
      route.traffic_class === (purpose === 'marketing' ? 'marketing' : 'transactional'),
  );
  const known = options.some((route) => `${route.id}/${route.revision}` === bound);
  const current = routes?.find((route) => `${route.id}/${route.revision}` === bound);
  return (
    <Field label={`${purpose[0]!.toUpperCase()}${purpose.slice(1)} route`}>
      <select name={`${purpose}_route`} value={value} onChange={(e) => setValue(e.target.value)}>
        <option value="">No route</option>
        {bound && !known && (
          <option value={bound}>
            {current?.name ?? binding!.id} · revision {binding!.revision}
            {routes ? ' · not active' : ''}
          </option>
        )}
        {options.map((route) => (
          <option key={`${route.id}/${route.revision}`} value={`${route.id}/${route.revision}`}>
            {route.name} · revision {route.revision} · {route.trust_tier}
          </option>
        ))}
      </select>
    </Field>
  );
}

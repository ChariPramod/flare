'use client';
import { useState } from 'react';
import type { Session } from '../lib/api';
import { isMissing, useAction, useApi } from '../lib/api';
import { Badge, ConfirmButton, ErrorBox, Field } from './ui';
import styles from './platform.module.css';

export type DeliverySettings = {
  delivery_mode: 'live' | 'capture' | 'redirect';
  redirect_to: string | null;
};
const modes = {
  live: {
    label: 'Live',
    tone: 'verified',
    help: 'Emails go to their real recipients.',
    confirm: 'From now on, emails from this environment reach their real recipients.',
  },
  capture: {
    label: 'Capture',
    tone: 'pending',
    help: 'Nothing is sent. Every email is kept in the test inbox.',
    confirm:
      'Recipients stop receiving email from this environment until you switch it back to live.',
  },
  redirect: {
    label: 'Redirect',
    tone: 'pending',
    help: 'Every email goes to one address of yours, instead of its real recipients.',
    confirm:
      'Every email from this environment goes to this address instead of its real recipients.',
  },
};

export function DeliveryMode({ session }: { session: Session }) {
  const query = useApi<DeliverySettings>('platform/settings');
  const save = useAction('platform/settings', 'PATCH', false, {
    successMessage: 'Delivery mode changed',
  });
  const [choice, setChoice] = useState<DeliverySettings['delivery_mode']>();
  const [address, setAddress] = useState<string>();
  if (query.isPending || isMissing(query.error)) return null;
  const { orgId, environmentId, role } = session.principal;
  const environment = session.organizations
    .find((organization) => organization.id === orgId)
    ?.environments.find((item) => item.id === environmentId);
  const writable = role !== 'viewer';
  const current = query.data;
  const mode = choice ?? current?.delivery_mode ?? 'live';
  const redirectTo = address ?? current?.redirect_to ?? '';
  const changed =
    mode !== current?.delivery_mode ||
    (mode === 'redirect' && redirectTo !== (current.redirect_to ?? ''));
  return (
    <section className="panel" aria-labelledby="delivery-mode">
      <div className={`panel-heading ${styles.heading}`}>
        <div>
          <h2 id="delivery-mode">Delivery mode</h2>
          <p>
            Where emails from {environment?.name ?? 'this environment'} go. Other environments keep
            their own mode.
          </p>
        </div>
        {current && (
          <Badge tone={modes[current.delivery_mode].tone}>
            {modes[current.delivery_mode].label}
          </Badge>
        )}
      </div>
      <ErrorBox error={query.error} />
      {current && (
        <>
          <fieldset className={styles.options} disabled={!writable || save.isPending}>
            <legend className="sr-only">Delivery mode</legend>
            {Object.entries(modes).map(([value, { label, help }]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="delivery_mode"
                  value={value}
                  checked={mode === value}
                  onChange={() => setChoice(value as DeliverySettings['delivery_mode'])}
                />
                <span>
                  <strong className="strong">{label}</strong>
                  <small>{help}</small>
                </span>
              </label>
            ))}
          </fieldset>
          {mode === 'redirect' && (
            <Field label="Send every email to">
              <input
                type="email"
                placeholder="you@yourcompany.com"
                value={redirectTo}
                disabled={!writable}
                onChange={(event) => setAddress(event.target.value)}
              />
            </Field>
          )}
          <div className={styles.save}>
            <ConfirmButton
              className="primary"
              disabled={!writable || !changed || (mode === 'redirect' && !redirectTo)}
              title={`Switch to ${modes[mode].label.toLowerCase()}?`}
              description={modes[mode].confirm}
              onConfirm={() =>
                save.mutateAsync({
                  delivery_mode: mode,
                  ...(mode === 'redirect' && { redirect_to: redirectTo }),
                })
              }
            >
              Save delivery mode
            </ConfirmButton>
          </div>
        </>
      )}
    </section>
  );
}

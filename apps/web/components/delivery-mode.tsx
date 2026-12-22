'use client';

import { ArrowLeftRight } from 'lucide-react';
import { useState } from 'react';
import type { Session } from '../lib/api';
import { isMissing, useAction, useApi } from '../lib/api';
import styles from './delivery-mode.module.css';
import { StatusPill } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { ChoiceCard, ChoiceCards } from './ds/choice-card';
import { ConfirmDialog } from './ds/dialog';
import { SectionCard } from './ds/page-layout';
import { Field, Input } from './ds/text-field';

export type DeliverySettings = {
  delivery_mode: 'live' | 'capture' | 'redirect';
  redirect_to: string | null;
};
type Mode = DeliverySettings['delivery_mode'];
export const modes = {
  live: {
    label: 'Live',
    tone: 'sage',
    help: 'Emails go to their real recipients.',
    confirm: 'From now on, emails from this environment reach their real recipients.',
  },
  capture: {
    label: 'Capture',
    tone: 'amber',
    help: 'Nothing is sent. Every email is kept in the test inbox.',
    confirm:
      'Recipients stop receiving email from this environment until you switch it back to live.',
  },
  redirect: {
    label: 'Redirect',
    tone: 'amber',
    help: 'Every email goes to one address of yours, instead of its real recipients.',
    confirm:
      'Every email from this environment goes to this address instead of its real recipients.',
  },
} as const;

export function DeliveryMode({ session }: { session: Session }) {
  const query = useApi<DeliverySettings>('platform/settings');
  const save = useAction('platform/settings', 'PATCH', false, {
    successMessage: 'Delivery mode changed',
  });
  const [choice, setChoice] = useState<Mode>();
  const [address, setAddress] = useState<string>();
  const [asking, setAsking] = useState(false);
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
    <SectionCard
      role="region"
      aria-label="Delivery mode"
      title="Delivery mode"
      description={`Where emails from ${environment?.name ?? 'this environment'} go. Other environments keep their own mode.`}
      action={
        current && (
          <StatusPill tone={modes[current.delivery_mode].tone}>
            {modes[current.delivery_mode].label}
          </StatusPill>
        )
      }
    >
      <div className={styles.form}>
        {query.error && (
          <Banner
            tone="red"
            action={
              <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
                Try again
              </Button>
            }
          >
            {query.error.message}
          </Banner>
        )}
        {current && (
          <>
            <ChoiceCards
              label="Delivery mode"
              value={mode}
              onValueChange={(value) => setChoice(value as Mode)}
              disabled={!writable || save.isPending}
            >
              {Object.entries(modes).map(([value, { label, help }]) => (
                <ChoiceCard key={value} value={value} title={label} description={help} />
              ))}
            </ChoiceCards>
            {mode === 'redirect' && (
              <Field label="Send every email to" className={styles.address}>
                <Input
                  type="email"
                  placeholder="you@yourcompany.com"
                  value={redirectTo}
                  disabled={!writable}
                  onChange={(event) => setAddress(event.target.value)}
                />
              </Field>
            )}
            <div className={styles.save}>
              {!writable && <span>Only people who can edit this workspace can change it.</span>}
              <Button
                variant="primary"
                disabled={!writable || !changed || (mode === 'redirect' && !redirectTo)}
                onClick={() => setAsking(true)}
              >
                Save delivery mode
              </Button>
            </div>
            <ConfirmDialog
              open={asking}
              onOpenChange={setAsking}
              icon={<ArrowLeftRight size={18} aria-hidden="true" />}
              title={`Switch to ${modes[mode].label.toLowerCase()}?`}
              description={modes[mode].confirm}
              confirmLabel="Confirm"
              cancelLabel="Keep it"
              onConfirm={async () => {
                await save.mutateAsync({
                  delivery_mode: mode,
                  ...(mode === 'redirect' && { redirect_to: redirectTo }),
                });
              }}
            />
          </>
        )}
      </div>
    </SectionCard>
  );
}

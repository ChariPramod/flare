'use client';
import { Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, useAction } from '../lib/api';
import type { Domain } from './domain-details';
import { Button } from './ds/button';
import { ConfirmDialog } from './ds/dialog';
import { SettingList } from './ds/form-layout';
import { PageSection, SectionCard } from './ds/page-layout';
import { Switch } from './ds/switch';
import { Field, Input } from './ds/text-field';
import { toast } from './ds/toast';
import { ProblemBanner } from './sending-parts';
import styles from './sending.module.css';

type Setting = 'open_tracking' | 'click_tracking' | 'sending' | 'receiving' | 'enforce_tls';
const tracking: [Setting, string, string][] = [
  ['open_tracking', 'Open tracking', 'Record opens with a signed tracking pixel.'],
  ['click_tracking', 'Click tracking', 'Route HTTP links through signed redirects.'],
];
const delivery: [Setting, string, string][] = [
  ['sending', 'Sending enabled', 'Allow verified addresses on this domain to send.'],
  ['receiving', 'Receiving enabled', 'Publish an MX record for inbound mail.'],
  ['enforce_tls', 'Require TLS', 'Use only transports that guarantee encrypted delivery.'],
];

export function DomainSettings({ domain, writable }: { domain: Domain; writable: boolean }) {
  const update = useAction(`domains/${domain.id}`, 'PATCH');
  const [subdomain, setSubdomain] = useState<string>();
  const changing = update.isPending ? (update.variables as Record<string, unknown>) : {};
  const switches = (settings: [Setting, string, string][]) => (
    <SettingList className={styles.switches}>
      {settings.map(([key, label, description]) => (
        <Switch
          key={key}
          label={label}
          description={description}
          checked={key in changing ? Boolean(changing[key]) : domain[key]}
          disabled={!writable || update.isPending}
          onCheckedChange={(checked) => update.mutate({ [key]: checked })}
        />
      ))}
    </SettingList>
  );
  return (
    <PageSection
      id="settings"
      data-tour="domains-settings"
      title="Settings"
      description={
        writable
          ? 'Any change sets the domain back to pending. Sending resumes once its DNS records are checked again.'
          : 'Changes need the editor, admin or owner role.'
      }
    >
      <ProblemBanner title="The change was not saved" error={update.error} />
      <div className={styles.pair}>
        <SectionCard
          title="Tracking"
          description="Use a branded tracking domain to measure engagement."
        >
          <div className={styles.fields}>
            {switches(tracking)}
            <form
              className={styles.inline}
              onSubmit={(event) => {
                event.preventDefault();
                if (subdomain === undefined) return;
                update.mutate(
                  { tracking_subdomain: subdomain },
                  { onSuccess: () => setSubdomain(undefined) },
                );
              }}
            >
              <Field label="Tracking subdomain">
                <Input
                  name="tracking_subdomain"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={subdomain ?? domain.tracking_subdomain}
                  disabled={!writable}
                  suffix={`.${domain.name}`}
                  onChange={(event) => setSubdomain(event.target.value)}
                />
              </Field>
              {writable && (
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  loading={update.isPending && 'tracking_subdomain' in changing}
                  disabled={subdomain === undefined || subdomain === domain.tracking_subdomain}
                >
                  Save tracking domain
                </Button>
              )}
            </form>
          </div>
        </SectionCard>
        <SectionCard title="Delivery" description="What this domain may do.">
          {switches(delivery)}
        </SectionCard>
      </div>
    </PageSection>
  );
}

export function DeleteDomain({ id, name }: { id: string; name: string }) {
  const [asking, setAsking] = useState(false);
  const router = useRouter();
  return (
    <SectionCard
      title="Delete this domain"
      description="Flare stops sending and receiving for it. Emails you already sent stay in the list."
      action={
        <Button size="sm" variant="danger-outline" onClick={() => setAsking(true)}>
          Delete domain
        </Button>
      }
    >
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<Trash2 size={18} aria-hidden="true" />}
        title={`Delete ${name}?`}
        description="It stops at once, and API keys limited to this domain are revoked. Adding the domain again creates new DNS records."
        confirmLabel="Delete domain"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await api(`platform/domains/${id}`, 'DELETE');
          toast.success(`${name} deleted`);
          router.push('/domains');
        }}
      />
    </SectionCard>
  );
}

'use client';
import { RefreshCw, Send } from 'lucide-react';
import { useState } from 'react';
import { useAction, useApi, type Session } from '../lib/api';
import { Compose } from './compose-email';
import { Connections } from './connections';
import { DomainClaim } from './domain-claim';
import { DomainStatus, type Domain, type DomainDetails } from './domain-details';
import { DomainDmarc } from './domain-dmarc';
import { DomainHealth } from './domain-health';
import { DomainReadiness } from './domain-readiness';
import { DomainRecords, LegacyRecords } from './domain-records';
import { DeleteDomain, DomainSettings } from './domain-settings';
import { Banner } from './ds/banner';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { PageTrail } from './page-trail';
import { DetailSkeleton, message, NotFound, ProblemBanner, ReadOnly } from './sending-parts';

export function DomainDetail({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<Domain>(`domains/${id}`, 5000);
  const details = useApi<DomainDetails>(`platform/domains/${id}`, 5000);
  const verify = useAction(
    `${details.data ? 'platform/' : ''}domains/${id}/verify`,
    'POST',
    false,
    {
      successMessage: 'Domain verification checked',
    },
  );
  const session = useApi<Session>('session');
  const [testing, setTesting] = useState(false);
  if (query.isPending) return <DetailSkeleton aside={false} label="Loading the domain" />;
  const domain = query.data;
  if (!domain)
    return (
      <PageBody>
        <PageHeader title="Domain" />
        <NotFound
          title="This domain could not be loaded"
          error={query.error}
          back={{ label: 'All domains', href: '/domains' }}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </PageBody>
    );
  const status = details.data?.status ?? domain.status;
  const check = {
    label: 'Verify DNS records',
    icon: <RefreshCw size={16} aria-hidden="true" />,
    loading: verify.isPending,
    onSelect: () => verify.mutate({}),
  };
  const verified = status === 'verified';
  const canSend = domain.status === 'verified' && domain.sending;
  const test = {
    label: 'Send a test email',
    icon: <Send size={16} aria-hidden="true" />,
    onSelect: () => setTesting(true),
  };
  const policy = details.data?.dmarc;
  return (
    <PageBody>
      <PageTrail items={[{ label: domain.name }]} />
      <PageHeader
        title={domain.name}
        status={<DomainStatus status={status} />}
        description={
          verified
            ? 'Every required record is in place. Keep them published.'
            : 'Publish these records with your DNS provider, then verify.'
        }
        primary={writable ? (verified && canSend ? test : verified ? undefined : check) : undefined}
        actions={writable ? (verified ? [check] : canSend ? [test] : []) : []}
        data-tour="domains-actions"
      />
      {!writable && (
        <ReadOnly>
          You can read and copy the DNS records. Verifying and changing this domain needs the
          editor, admin or owner role.
        </ReadOnly>
      )}
      {Boolean(verify.error) && (
        <Banner tone="red" title="Verification did not finish">
          {message(verify.error)}
        </Banner>
      )}
      <ProblemBanner
        title="Refresh failed, showing the last loaded version"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
      {details.data && status !== 'verified' && (
        <DomainClaim
          id={id}
          name={domain.name}
          writable={writable}
          held={details.data.records.some(({ problem }) => problem?.includes('/domains/claim'))}
        />
      )}
      <DomainReadiness domain={domain} />
      <Connections kind="domain" id={id} />
      {details.data ? (
        <>
          <DomainRecords domain={details.data} writable={writable} />
          <DomainHealth id={id} />
          <DomainDmarc
            id={id}
            verified={verified}
            published={
              policy?.found?.[0] ?? (policy?.status === 'verified' ? policy.value : undefined)
            }
            writable={writable}
          />
        </>
      ) : (
        !details.isPending && <LegacyRecords domain={domain} />
      )}
      <DomainSettings domain={domain} writable={writable} />
      {writable && <DeleteDomain id={id} name={domain.name} />}
      <Compose
        open={testing}
        onOpenChange={setTesting}
        draft={{
          title: `Test ${domain.name}`,
          note: {
            title: 'A real email from this domain',
            text: 'It goes to your own address. When it arrives, open its headers: SPF, DKIM and DMARC should say pass.',
          },
          request: {
            from: `hello@${domain.name}`,
            to: session.data ? [session.data.user.email] : [],
            subject: `Test from ${domain.name}`,
            text: `This is a test email from ${domain.name}.\n\nIf you can read this, the domain sends.`,
          },
        }}
      />
    </PageBody>
  );
}

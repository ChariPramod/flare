'use client';
import { date } from '../lib/api';
import type { Domain } from './domain-details';
import { Badge, StatusPill } from './ds/badge';
import { Banner } from './ds/banner';
import { DataList, DataListItem } from './ds/data-list';
import { SectionCard } from './ds/page-layout';
import { Stepper, type StepItem } from './ds/stepper';
import { Quiet, words } from './sending-parts';
import styles from './sending.module.css';

const oneDay = 24 * 60 * 60 * 1000;
const alignment = (value: boolean | null | undefined) =>
  value == null ? 'Unknown' : value ? 'Aligned' : 'Not aligned';

function readinessSteps(domain: Domain, now: number) {
  const checked = domain.checked_at ? Date.parse(domain.checked_at) : NaN;
  const known = Number.isFinite(checked);
  const fresh = known && checked <= now && now - checked < oneDay;
  const ownership = domain.ownership_status ?? domain.status;
  const ready = domain.readiness?.transports?.filter((transport) => transport.ready).length ?? 0;
  const steps: (StepItem & { done: boolean })[] = [
    {
      label: 'Domain ownership',
      description: words(ownership),
      done: ownership === 'verified',
    },
    {
      label: 'DNS evidence',
      description: !known
        ? 'Freshness unavailable'
        : fresh
          ? 'DNS evidence less than 24 hours old'
          : 'DNS evidence stale or future dated',
      done: fresh,
    },
    {
      label: 'Provider route',
      description: domain.readiness?.blockers?.length
        ? 'Blocked, see below'
        : ready
          ? `${ready} ${ready === 1 ? 'route passes' : 'routes pass'}`
          : 'No route passes yet',
      done: ready > 0 && !domain.readiness?.blockers?.length,
    },
  ];
  const next = steps.findIndex(({ done }) => !done);
  return { steps, current: next === -1 ? steps.length : next };
}

export function DomainReadiness({ domain }: { domain: Domain }) {
  const { readiness } = domain;
  const { steps, current } = readinessSteps(domain, Date.now());
  const transports = readiness?.transports ?? [];
  const blockers = readiness?.blockers ?? [];
  return (
    <SectionCard
      title="Sending readiness"
      description={`DNS checked ${date(domain.checked_at)}`}
      role="region"
      data-tour="domains-readiness"
      aria-label="Domain sending readiness"
      action={<Badge>{readiness?.environment ?? 'Environment unavailable'}</Badge>}
    >
      <div className={styles.readiness}>
        <Stepper
          label="Steps to send from this domain"
          steps={steps}
          current={current}
          invalid={domain.status === 'failed' || domain.status === 'partially_failed'}
        />
        {!readiness && (
          <Banner tone="amber" title="Transport readiness is unavailable">
            Contact your platform operator before real sending.
          </Banner>
        )}
        {blockers.length > 0 && (
          <ul aria-label="Blockers" className={styles.blockers}>
            {blockers.map((blocker) => (
              <li key={blocker}>Blocked: {blocker.replaceAll('_', ' ')}.</li>
            ))}
          </ul>
        )}
        {transports.length > 0 && (
          <DataList aria-label="Provider routes" className={styles.inset}>
            {transports.map((transport) => (
              <DataListItem
                key={transport.transport_instance}
                title={transport.transport_instance}
                badge={<Badge>{transport.provider}</Badge>}
                detail={[
                  `DKIM: ${alignment(transport.dkim_aligned)}`,
                  `SPF: ${alignment(transport.spf_aligned)}`,
                  ...transport.blockers.map((blocker) => blocker.replaceAll('_', ' ')),
                ].join(' · ')}
                action={
                  <StatusPill tone={transport.ready ? 'sage' : 'amber'}>
                    {transport.ready ? 'Readiness passes' : 'Blocked'}
                  </StatusPill>
                }
              />
            ))}
          </DataList>
        )}
        {readiness && !transports.length && (
          <Quiet>No approved transport readiness is available for this domain.</Quiet>
        )}
        <Quiet>
          {readiness?.environment === 'Development' &&
            'Development checks do not certify Production readiness. '}
          Production requires DNS and transport evidence less than 24 hours old. Flare refreshes
          verified-domain DNS hourly; provider evidence, organization approval, sending limits and
          route assignments are reviewed by your platform operator.
        </Quiet>
      </div>
    </SectionCard>
  );
}

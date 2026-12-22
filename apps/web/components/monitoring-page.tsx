'use client';
import { Globe, Plus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { startTransition, useOptimistic } from 'react';
import { isMissing, useApi, type Session } from '../lib/api';
import { StatusPill } from './ds/badge';
import { Button } from './ds/button';
import { Card } from './ds/card';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { FilterChip } from './ds/filter-chip';
import { PageHeader } from './ds/page-header';
import { PageBody, PageSection } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { TextLink } from './ds/text-link';
import type { Alert, Rule } from './monitoring/alerts';
import { AlertLink } from './monitoring/alert-link';
import { AlertsCard } from './monitoring/alerts-card';
import { RateCard, SpeedCard, VolumeChart, sendsAndErrors } from './monitoring/board';
import styles from './monitoring/board.module.css';
import { BusyCard } from './monitoring/busy-card';
import {
  beforeName,
  changeOf,
  periods,
  reportRange,
  type Days,
  type Latency,
  type Listed,
  type Overview,
  type Volume,
} from './monitoring/data';
import { Destinations } from './monitoring/destinations';
import { DeliverabilityCard, Outcomes, UsageCard, outcomes } from './monitoring/details';
import { HeldBack } from './monitoring/held-back';
import { LiveEvents } from './monitoring/live-events';
import { periodRange } from './monitoring/links';
import { EngineMissing } from './monitoring/parts';
import { BounceReasons, TopLinks } from './monitoring/reasons';
import { emailsHref, type EmailFilter } from './operations/links';
import { plural } from './side-panel/sections/numbers';

const slowestAllowed = 300;

export function MonitoringPage() {
  const [params, setParams] = useOptimistic<URLSearchParams>(useSearchParams());
  const [days, periodName] = periods.find(([value]) => value === params.get('days')) ?? periods[0];
  const hourly = days === '1';
  const domainId = params.get('domain_id') ?? '';
  const sandbox = params.get('include_sandbox') === 'true';
  const outcome = outcomes.find((item) => item.key === params.get('metric')) ?? outcomes[0]!;
  const change = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    startTransition(() => {
      setParams(next);
      window.history.replaceState(null, '', `?${next}`);
    });
  };
  const now = new Date();
  const chosen = {
    ...(domainId && { domain_id: domainId }),
    ...(sandbox && { include_sandbox: 'true' }),
  };
  const scope = new URLSearchParams({ ...reportRange(days, now), ...chosen }).toString();
  const busyScope = hourly
    ? new URLSearchParams({ ...reportRange('7', now), ...chosen }).toString()
    : scope;
  const range = periodRange(days, now);
  const filter: EmailFilter = domainId ? { domain_id: domainId } : {};
  const openEmails = (more: EmailFilter) => emailsHref({ ...filter, ...more }, range);
  const volume = useApi<Volume>(`platform/metrics/timeseries?${scope}`, 30000, true);
  const overview = useApi<Overview>(`platform/metrics?${scope}`, 60000, true);
  const latency = useApi<Latency>(`platform/metrics/latency?${scope}`, 60000, true);
  const open = useApi<Listed<Alert>>('platform/alerts?status=open&limit=10', 60000);
  const resolved = useApi<Listed<Alert>>('platform/alerts?status=resolved&limit=2', 60000);
  const rules = useApi<Listed<Rule>>('platform/alerts/rules?limit=50', 60000);
  const domains = useApi<{ id: string; name: string }[]>('domains');
  const session = useApi<Session>('session');
  const writable = session.data !== undefined && session.data.principal.role !== 'viewer';

  if (isMissing(volume.error))
    return (
      <PageBody>
        <PageHeader
          title="Monitoring"
          description="What happens to your email, from your request to the mailbox."
        />
        <EngineMissing />
      </PageBody>
    );

  const alerts = open.data?.data ?? [];
  const alertCount = `${alerts.length}${open.data?.has_more ? '+' : ''}`;
  const domainName = domains.data?.find(({ id }) => id === domainId)?.name;
  const nothing =
    volume.data?.totals.received === 0 && overview.data?.previous.totals.received === 0;
  const slowFrom =
    1000 *
    Math.min(
      ...(rules.data?.data
        .filter(({ metric, enabled }) => enabled && metric === 'delivery_latency')
        .map(({ threshold }) => threshold) ?? []),
      slowestAllowed,
    );
  const alertsCard = <AlertsCard open={open} resolved={resolved} rules={rules.data?.data} />;
  return (
    <PageBody>
      <PageHeader
        title="Monitoring"
        description={`Every email ${
          domainName ? `sent from ${domainName}` : 'this environment sent'
        } in the ${periodName.toLowerCase()}.`}
        status={
          alerts.length > 0 && (
            <StatusPill
              tone="amber"
              role="status"
              aria-label={`${alertCount} open ${alerts.length === 1 ? 'alert' : 'alerts'}`}
            >
              {open.data?.has_more ? `${alertCount} alerts` : plural(alerts.length, 'alert')}
            </StatusPill>
          )
        }
        controls={
          <>
            <FilterChip
              selected={sandbox}
              onSelectedChange={(on) => change('include_sandbox', on ? 'true' : '')}
            >
              Include test emails
            </FilterChip>
            <Select
              aria-label="Domain"
              tone="surface"
              leading={<Globe size={16} aria-hidden="true" />}
              value={domainId || 'all'}
              onValueChange={(value) => change('domain_id', value === 'all' ? '' : value)}
              className={styles.domain}
            >
              <SelectItem value="all">All domains</SelectItem>
              {domains.data?.map(({ id, name }) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </Select>
            <Select
              aria-label="Period"
              tone="surface"
              value={days}
              onValueChange={(value) => change('days', value as Days)}
              className={styles.period}
            >
              {periods.map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </Select>
          </>
        }
        primary={
          writable
            ? { label: 'New alert', icon: <Plus size={16} />, href: '/alerts?create=rule' }
            : undefined
        }
      />
      <div className={styles.board}>
        {nothing ? (
          <div className={styles.grid}>
            <Card className={styles.nothing}>
              <EmptyState
                picture={<EmptyPicture name="events" />}
                title="No email in this period"
                action={
                  sandbox ? (
                    <Button variant="primary" href="/overview">
                      Send your first email
                    </Button>
                  ) : (
                    <Button variant="primary" onClick={() => change('include_sandbox', 'true')}>
                      Include test emails
                    </Button>
                  )
                }
              >
                {sandbox
                  ? 'Charts fill in within seconds of your next email.'
                  : 'Charts fill in within seconds of your next email. Test emails are counted only when you include them.'}
              </EmptyState>
            </Card>
            {alertsCard}
          </div>
        ) : (
          <div className={styles.grid}>
            <VolumeChart
              tour="monitoring-volume"
              name="Sends and errors"
              summary={
                hourly
                  ? 'By hour. Errors are emails that bounced or failed.'
                  : 'By day. Errors are emails that bounced or failed.'
              }
              query={volume}
              series={sendsAndErrors}
              filter={filter}
              empty="No email in this period"
            />
            <RateCard
              query={volume}
              change={changeOf(overview.data, 'delivery_rate')}
              before={beforeName(days)}
              range={range}
              filter={filter}
            />
            <SpeedCard
              query={latency}
              open={openEmails}
              link={
                <AlertLink metric="delivery_latency" rules={rules.data?.data} writable={writable} />
              }
            />
            {alertsCard}
            <BusyCard scope={busyScope} period={hourly ? 'Last 7 days' : periodName} />
            <LiveEvents />
          </div>
        )}
      </div>
      {!nothing && (
        <>
          <Destinations
            scope={scope}
            hourly={hourly}
            periods={volume.data?.data.map(({ period }) => period) ?? []}
            periodName={periodName}
            latency={latency}
            slowFrom={slowFrom}
            open={openEmails}
          />
          <HeldBack />
          <PageSection
            title="Every outcome"
            data-tour="monitoring-outcomes"
            action={
              <TextLink
                arrow
                href={`/metrics?${new URLSearchParams({
                  days,
                  ...(domainId && { domain_id: domainId }),
                })}#compare`}
              >
                Compare domains, templates or tags
              </TextLink>
            }
            description={`Choose a number to chart it.${
              overview.data?.previous.totals.sent
                ? ` Changes compare with ${beforeName(days)}.`
                : ''
            }`}
          >
            <Outcomes
              query={volume}
              overview={overview.data}
              chosen={outcome}
              hourly={hourly}
              range={range}
              filter={filter}
              rules={rules.data?.data}
              writable={writable}
              onChoose={(key) => change('metric', key)}
            />
          </PageSection>
          <BounceReasons scope={scope} range={range} filter={filter} />
        </>
      )}
      <div className={styles.board}>
        <div className={styles.pair}>
          <div className={styles.stack}>
            <DeliverabilityCard days={days} domainId={domainId} writable={writable} />
            {nothing ? <LiveEvents /> : <TopLinks scope={scope} range={range} filter={filter} />}
          </div>
          <UsageCard rules={rules.data?.data} writable={writable} />
        </div>
      </div>
    </PageBody>
  );
}

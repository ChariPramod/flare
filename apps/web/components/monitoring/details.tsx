'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import { date, useApi } from '../../lib/api';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ds/accordion';
import { StatusPill } from '../ds/badge';
import { Button } from '../ds/button';
import { Card } from '../ds/card';
import { counts } from '../ds/chart';
import { EmptyState } from '../ds/empty-state';
import { Progress } from '../ds/progress';
import { Skeleton, SkeletonText } from '../ds/skeleton';
import { ChangeChip } from '../ds/stat-tile';
import { TextLink } from '../ds/text-link';
import type { DayRange } from '../operations/address';
import { emailsHref, type EmailFilter } from '../operations/links';
import { AlertLink } from './alert-link';
import type { Rule } from './alerts';
import { VolumeChart } from './board';
import { changeOf, isHour, type Counted, type Overview, type Volume } from './data';
import styles from './details.module.css';
import { alertMetricOf, filterFor } from './links';
import { Figures, ReportCard, withCode } from './parts';

export const percent = (value: number) =>
  `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;

const ofDelivered = ({ delivered }: Counted, rate: number) =>
  delivered ? `${percent(rate)} of delivered` : 'no delivery confirmed yet';

export const outcomes = [
  { key: 'sent', label: 'Sent', note: (t) => `of ${counts.full(t.received)} accepted by Flare` },
  { key: 'delivered', label: 'Delivered', note: (t) => `${percent(t.delivery_rate)} of sent` },
  { key: 'delivery_delayed', label: 'Delayed', note: () => 'needed another try', fewer: true },
  {
    key: 'bounced',
    label: 'Bounced',
    note: (t) => `${percent(t.bounce_rate)} of sent`,
    bad: true,
    fewer: true,
  },
  {
    key: 'failed',
    label: 'Failed',
    note: (t) => `and ${counts.full(t.suppressed)} suppressed`,
    bad: true,
    fewer: true,
  },
  {
    key: 'complained',
    label: 'Marked as spam',
    note: (t) => ofDelivered(t, t.complaint_rate),
    bad: true,
    fewer: true,
  },
  { key: 'unique_opened', label: 'Opened', note: (t) => ofDelivered(t, t.open_rate) },
  { key: 'unique_clicked', label: 'Clicked', note: (t) => ofDelivered(t, t.click_rate) },
] satisfies {
  key: keyof Counted;
  label: string;
  note: (totals: Counted) => string;
  bad?: boolean;
  fewer?: boolean;
}[];
export type Outcome = (typeof outcomes)[number];

export function Outcomes({
  query,
  overview,
  chosen,
  hourly,
  range,
  filter,
  rules,
  writable,
  onChoose,
}: {
  query: UseQueryResult<Volume>;
  overview?: Overview;
  chosen: Outcome;
  hourly: boolean;
  range: DayRange;
  filter: EmailFilter;
  rules?: Rule[];
  writable: boolean;
  onChoose: (key: string) => void;
}) {
  const totals = query.data?.totals;
  const watched = alertMetricOf(chosen.key);
  const byHour = query.data?.data[0] ? isHour(query.data.data[0].period) : hourly;
  return (
    <div className={styles.outcomes}>
      {(totals || query.isPending) && (
        <div className={styles.tiles} role="group" aria-label="Totals">
          {outcomes.map((item) => {
            const change = changeOf(overview, item.key);
            return totals ? (
              <Card
                key={item.key}
                className={styles.tile}
                selected={item === chosen}
                onClick={() => onChoose(item.key)}
              >
                <span>{item.label}</span>
                <span className={styles.figure}>
                  <strong>{counts.full(totals[item.key])}</strong>
                  {change !== undefined && (
                    <ChangeChip change={change} goodWhen={'fewer' in item ? 'down' : 'up'} />
                  )}
                </span>
                <small>{item.note(totals)}</small>
              </Card>
            ) : (
              <Card key={item.key} className={styles.tile}>
                <span>{item.label}</span>
                <Skeleton width={72} height={28} />
                <Skeleton shape="text" width="80%" />
              </Card>
            );
          })}
        </div>
      )}
      <VolumeChart
        name={`${chosen.label} ${byHour ? 'per hour' : 'per day'}`}
        summary="Counted per recipient, at the time the email was created."
        query={query}
        empty={`${chosen.label}: none in this period`}
        filter={filter}
        picker={
          <span className={styles.links}>
            {watched && <AlertLink metric={watched} rules={rules} writable={writable} />}
            {Boolean(totals?.[chosen.key]) && (
              <TextLink href={emailsHref({ ...filter, ...filterFor(chosen.key) }, range)} arrow>
                Show these emails
              </TextLink>
            )}
          </span>
        }
        series={({ data }) => [
          {
            key: chosen.key,
            name: chosen.label,
            color: 'bad' in chosen && chosen.bad ? 'red' : 'sage',
            values: data.map((row) => row[chosen.key]),
          },
        ]}
      />
    </div>
  );
}

type Verdict = {
  status: 'healthy' | 'watch' | 'act';
  summary: string;
  next_steps: string[];
  sent: number;
  bounce_rate: number;
  complaint_rate: number;
};
type Deliverability = {
  status: Verdict['status'];
  summary: string;
  domains: (Verdict & {
    domain_id: string;
    domain_name: string;
    providers: (Verdict & { provider: string })[];
  })[];
};
const verdicts = {
  act: ['red', 'Act'],
  watch: ['amber', 'Watch'],
  healthy: ['sage', 'Healthy'],
} as const;
const severity = Object.keys(verdicts);
const verdict = (status: Verdict['status']) => {
  const [tone, text] = verdicts[status];
  return <StatusPill tone={tone}>{text}</StatusPill>;
};
const plainStep = (step: string) =>
  step
    .replace('GET /metrics/bounces', 'the bounce reasons on this page')
    .replace('by GET /domains/{id}', 'on the domain’s page');

export function DeliverabilityCard({
  days,
  domainId,
  writable,
}: {
  days: string;
  domainId: string;
  writable: boolean;
}) {
  const query = useApi<Deliverability>(`platform/health/deliverability?days=${days}`, 60000, true);
  return (
    <ReportCard
      title="Deliverability"
      description="How mailbox providers see each domain, and what to do next."
      query={query}
      action={query.data && verdict(query.data.status)}
      skeleton={<SkeletonText lines={6} />}
    >
      {({ summary, domains }) => {
        const shown = domains
          .filter((domain) => !domainId || domain.domain_id === domainId)
          .toSorted((a, b) => severity.indexOf(a.status) - severity.indexOf(b.status));
        if (!shown.length)
          return (
            <EmptyState
              size="compact"
              title="No domains yet"
              action={
                writable && (
                  <Button size="sm" href="/domains">
                    Add a domain
                  </Button>
                )
              }
            >
              Reports start with the first domain you send from.
            </EmptyState>
          );
        return (
          <>
            {!domainId && <p className={styles.summary}>{withCode(summary)}</p>}
            <ul className={styles.domains}>
              {shown.map((domain) => (
                <li key={domain.domain_id}>
                  <DomainVerdict domain={domain} />
                </li>
              ))}
            </ul>
          </>
        );
      }}
    </ReportCard>
  );
}

function DomainVerdict({ domain }: { domain: Deliverability['domains'][number] }) {
  return (
    <>
      <div className={styles.domain}>
        <TextLink variant="quiet" href={`/domains/${domain.domain_id}`}>
          {domain.domain_name}
        </TextLink>
        {verdict(domain.status)}
      </div>
      <p>{withCode(domain.summary)}</p>
      {domain.next_steps.length > 0 && (
        <ul className={styles.steps} aria-label={`Next steps for ${domain.domain_name}`}>
          {domain.next_steps.map((step) => (
            <li key={step}>{plainStep(step)}</li>
          ))}
        </ul>
      )}
      {domain.providers.length > 0 && (
        <Accordion type="single" collapsible className={styles.providers}>
          <AccordionItem value="providers">
            <AccordionTrigger>By mailbox provider</AccordionTrigger>
            <AccordionContent>
              <div className={styles.scroll} tabIndex={0} role="group" aria-label="Providers">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Provider</th>
                      <th scope="col">Sent</th>
                      <th scope="col">Bounced</th>
                      <th scope="col">Spam</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {domain.providers.map((row) => (
                      <tr key={row.provider}>
                        <th scope="row">{row.provider}</th>
                        <td>{counts.full(row.sent)}</td>
                        <td>{percent(row.bounce_rate)}</td>
                        <td>{percent(row.complaint_rate)}</td>
                        <td>{verdicts[row.status][1]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
    </>
  );
}

type Allowance = { sent: number; received: number; limit: number; resets_at: string };
type Usage = {
  emails: { daily: Allowance; monthly: Allowance; per_minute_limit: number; sending_state: string };
  contacts: { used: number };
  domains: { used: number };
  automation_runs: { used: number };
  rate_limit: { limit: number };
};
function Quota({
  label,
  allowance,
  reset,
}: {
  label: string;
  allowance: Allowance;
  reset: string;
}) {
  return (
    <div className={styles.quota}>
      <Progress label={label} labelled tone="quota" value={allowance.sent} max={allowance.limit} />
      <p>
        {allowance.sent > allowance.limit &&
          `${counts.full(allowance.sent)} sent, over the limit. `}
        {allowance.sent > 0 && `${reset} ${date(allowance.resets_at)}. `}
        {counts.full(allowance.received)} received.
      </p>
    </div>
  );
}

export function UsageCard({ rules, writable }: { rules?: Rule[]; writable: boolean }) {
  const query = useApi<Usage>('platform/usage', 60000);
  return (
    <ReportCard
      title="Usage"
      description="Recipients your organization sent to, against its limits."
      query={query}
      action={<AlertLink metric="quota_usage" rules={rules} writable={writable} />}
      skeleton={<SkeletonText lines={8} />}
    >
      {({ emails, contacts, domains, automation_runs, rate_limit }) => {
        const state = emails.sending_state.replaceAll('_', ' ');
        return (
          <>
            <Quota
              label="Last 24 hours"
              allowance={emails.daily}
              reset="The oldest of these stop counting on"
            />
            <Quota label="This month" allowance={emails.monthly} reset="Starts again on" />
            <div className={styles.facts}>
              <Figures
                rows={[
                  {
                    name: 'Sending access',
                    value: state.charAt(0).toUpperCase() + state.slice(1),
                  },
                  { name: 'Recipients per minute', value: counts.full(emails.per_minute_limit) },
                  { name: 'API requests per second', value: counts.full(rate_limit.limit) },
                  { name: 'Domains', value: counts.full(domains.used) },
                  { name: 'Contacts', value: counts.full(contacts.used) },
                  {
                    name: 'Automation runs this month',
                    value: counts.full(automation_runs.used),
                  },
                ]}
              />
            </div>
          </>
        );
      }}
    </ReportCard>
  );
}

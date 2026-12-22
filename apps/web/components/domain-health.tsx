'use client';
import { CircleCheck, CircleHelp, CircleX, RotateCw, TriangleAlert } from 'lucide-react';
import { useApi } from '../lib/api';
import { hrefOf } from '../lib/connections';
import { Badge } from './ds/badge';
import { Button } from './ds/button';
import { Card } from './ds/card';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { formatNumber } from './ds/motion';
import { PageSection } from './ds/page-layout';
import { ProgressRing } from './ds/progress-ring';
import { SkeletonCard } from './ds/skeleton';
import { TextLink } from './ds/text-link';
import { problems } from './email-filter';
import { ProblemBanner, WithCode } from './sending-parts';
import styles from './sending.module.css';

type Outcome = 'pass' | 'warn' | 'fail' | 'unknown';
type Health = {
  score: number;
  checks: Record<'spf' | 'dkim' | 'dmarc' | 'mx' | 'return_path', Outcome>;
  findings: {
    id: string;
    severity: 'high' | 'medium' | 'low';
    title: string;
    detail: string;
    fix: string;
  }[];
  reputation: {
    status: 'healthy' | 'warning' | 'critical' | 'not_enough_data';
    sent: number;
    delivered: number;
    bounced: number;
    complained: number;
    bounce_rate: number;
    complaint_rate: number;
  };
};
const outcomes = {
  pass: ['passes', CircleCheck, 'sage'],
  warn: ['needs attention', TriangleAlert, 'amber'],
  fail: ['fails', CircleX, 'red'],
  unknown: ['could not be checked', CircleHelp, 'neutral'],
} as const;
const checkNames = {
  spf: 'SPF',
  dkim: 'DKIM',
  dmarc: 'DMARC',
  mx: 'Incoming mail',
  return_path: 'Return path',
};
const severities = {
  high: ['Fix now', 'red'],
  medium: ['Fix soon', 'amber'],
  low: ['Improve', 'neutral'],
} as const;
const reputations = {
  healthy: ['Healthy', 'sage'],
  warning: ['Watch', 'amber'],
  critical: ['Act', 'red'],
  not_enough_data: ['Not enough email yet', 'neutral'],
} as const;
const percent = (rate: number) =>
  `${(rate * 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;

export function DomainHealth({ id }: { id: string }) {
  const query = useApi<Health>(`platform/domains/${id}/health`);
  const health = query.data;
  return (
    <PageSection
      title="Health"
      data-tour="domains-health"
      aria-label="Domain health"
      aria-labelledby={undefined}
      description="What mailbox providers find when they check this domain."
      action={
        <Button
          size="sm"
          variant="outline"
          loading={query.isFetching}
          leading={<RotateCw size={16} aria-hidden="true" />}
          onClick={() => void query.refetch()}
        >
          Check again
        </Button>
      }
    >
      <ProblemBanner title="The health check failed" error={query.error} />
      {query.isPending && <SkeletonCard lines={4} />}
      {health && (
        <Card className={styles.health}>
          <div className={styles.healthFacts}>
            <div className={styles.score}>
              <ProgressRing
                size="lg"
                label="Health score"
                value={health.score}
                tone={health.score >= 80 ? 'sage' : health.score >= 50 ? 'amber' : 'red'}
              />
              <p>
                <strong>{health.score}</strong> out of 100
              </p>
            </div>
            <ul aria-label="Checks" className={styles.checks}>
              {Object.entries(checkNames).map(([key, name]) => {
                const [meaning, Icon, tone] =
                  outcomes[health.checks[key as keyof typeof checkNames]];
                return (
                  <li key={key} data-tone={tone}>
                    <Icon size={16} aria-hidden="true" />
                    <span>
                      {name} {meaning}
                    </span>
                  </li>
                );
              })}
            </ul>
            <div className={styles.reputation}>
              <div className={styles.between}>
                <h3>Last 30 days</h3>
                <Badge tone={reputations[health.reputation.status][1]}>
                  {reputations[health.reputation.status][0]}
                </Badge>
              </div>
              <KeyValueList>
                <KeyValue label="Sent" mono>
                  {formatNumber(health.reputation.sent)}
                </KeyValue>
                <KeyValue label="Delivered" mono>
                  {formatNumber(health.reputation.delivered)}
                </KeyValue>
                <KeyValue label="Bounced" mono>
                  {formatNumber(health.reputation.bounced)} (
                  {percent(health.reputation.bounce_rate)})
                </KeyValue>
                <KeyValue label="Marked as spam" mono>
                  {formatNumber(health.reputation.complained)} (
                  {percent(health.reputation.complaint_rate)})
                </KeyValue>
              </KeyValueList>
              <TextLink
                arrow
                href={hrefOf('email', { filter: { domain_id: id, status: problems } })}
              >
                Emails with a problem
              </TextLink>
              <TextLink arrow href={`/monitoring?domain_id=${id}`}>
                See this domain in Monitoring
              </TextLink>
            </div>
          </div>
          {health.findings.length ? (
            <ul aria-label="Findings" className={styles.findings}>
              {health.findings.map((finding) => (
                <li key={finding.id}>
                  <div className={styles.between}>
                    <h3>{finding.title}</h3>
                    <Badge tone={severities[finding.severity][1]}>
                      {severities[finding.severity][0]}
                    </Badge>
                  </div>
                  <p>
                    <WithCode text={finding.detail} />
                  </p>
                  <p>
                    <strong>What to do:</strong> <WithCode text={finding.fix} />
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState size="compact" icon={<CircleCheck />} title="Nothing to fix">
              Every check on this domain passed.
            </EmptyState>
          )}
        </Card>
      )}
    </PageSection>
  );
}

'use client';
import type { Session } from '../lib/api';
import { useApi } from '../lib/api';
import type { DeliverySettings } from './delivery-mode';
import { modes } from './delivery-mode';
import { StatusPill } from './ds/badge';
import { Button } from './ds/button';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { PageHeader } from './ds/page-header';
import { PageBody, SectionCard } from './ds/page-layout';
import { SkeletonCard, SkeletonSwap } from './ds/skeleton';
import { message, ProblemBanner } from './sending-parts';
import styles from './settings.module.css';

type Environment = DeliverySettings & {
  id: string;
  name: string;
  verified_domains: number;
  active_api_keys: number;
};

export function EnvironmentSettings({ session }: { session: Session }) {
  const query = useApi<Environment[]>('environments');
  const failed = Boolean(query.error) && !query.data;
  return (
    <PageBody>
      <PageHeader
        title="Environments"
        description="Each environment has its own domains, API keys and emails, and its own delivery mode."
      />
      {query.data && (
        <ProblemBanner
          title="Environments could not be refreshed"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      <SkeletonSwap
        loading={query.isPending}
        label="Loading environments"
        skeleton={
          <div className={styles.pair}>
            <SkeletonCard lines={4} />
            <SkeletonCard lines={4} />
          </div>
        }
      >
        {failed ? (
          <EmptyState
            kind="failure"
            picture={<EmptyPicture name="events" />}
            title="Environments could not be loaded"
            action={
              <Button
                size="sm"
                variant="outline"
                loading={query.isFetching}
                onClick={() => void query.refetch()}
              >
                Retry
              </Button>
            }
          >
            {message(query.error)}
          </EmptyState>
        ) : (
          <div className={styles.pair}>
            {query.data?.map((environment) => (
              <SectionCard
                key={environment.id}
                role="region"
                aria-label={environment.name}
                title={environment.name}
                action={
                  <StatusPill tone={modes[environment.delivery_mode].tone}>
                    {modes[environment.delivery_mode].label}
                  </StatusPill>
                }
                link={
                  environment.id === session.principal.environmentId
                    ? { label: 'Change delivery mode', href: '/settings' }
                    : undefined
                }
                note={
                  environment.id === session.principal.environmentId
                    ? 'You are here'
                    : 'Switch to it in the side panel to change it'
                }
              >
                <KeyValueList>
                  <KeyValue label="Environment ID" mono copy={environment.id}>
                    {environment.id}
                  </KeyValue>
                  <KeyValue label="Emails">
                    {environment.redirect_to
                      ? `All go to ${environment.redirect_to}`
                      : modes[environment.delivery_mode].help}
                  </KeyValue>
                  <KeyValue label="Verified domains">{environment.verified_domains}</KeyValue>
                  <KeyValue label="Active API keys">{environment.active_api_keys}</KeyValue>
                </KeyValueList>
              </SectionCard>
            ))}
          </div>
        )}
      </SkeletonSwap>
    </PageBody>
  );
}

'use client';
import { useApi } from '../lib/api';
import { Button } from './ds/button';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { PageHeader } from './ds/page-header';
import { PageBody, SectionCard } from './ds/page-layout';
import { SkeletonCard, SkeletonSwap } from './ds/skeleton';
import { message, ProblemBanner } from './sending-parts';
import styles from './settings.module.css';

type Environment = {
  id: string;
  name: string;
};

export function EnvironmentSettings() {
  const query = useApi<Environment[]>('environments');
  const failed = Boolean(query.error) && !query.data;
  return (
    <PageBody>
      <PageHeader
        title="Environments"
        description="Keep development and production isolated. Publish only when you’re ready."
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
            <SkeletonCard lines={3} />
            <SkeletonCard lines={3} />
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
              >
                <KeyValueList>
                  <KeyValue label="Environment ID" mono copy={environment.id}>
                    {environment.id}
                  </KeyValue>
                </KeyValueList>
              </SectionCard>
            ))}
          </div>
        )}
      </SkeletonSwap>
    </PageBody>
  );
}

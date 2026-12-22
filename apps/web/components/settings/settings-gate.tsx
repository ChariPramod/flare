'use client';
import type { ReactNode } from 'react';
import { isMissing } from '../../lib/api';
import { Skeleton } from '../ds/skeleton';
import { EngineMissing, ProblemBanner } from '../sending-parts';
import { useSettings, type EnvironmentSettings } from './use-settings';

export function SettingsGate({
  children,
}: {
  children: (settings: EnvironmentSettings) => ReactNode;
}) {
  const query = useSettings();
  if (query.data) return children(query.data);
  if (isMissing(query.error)) return <EngineMissing />;
  if (query.error)
    return (
      <ProblemBanner
        title="These settings could not be loaded"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  return (
    <div aria-busy="true" aria-label="Loading settings">
      <Skeleton style={{ height: 240 }} />
    </div>
  );
}

'use client';

import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react';
import { api, ApiError, useApi, type Workflow } from '../../lib/api';
import type { Integration } from '../people/providers';
import { base, type Entries } from '../content-names';
import { Button } from '../ds/button';
import { SectionCard } from '../ds/page-layout';
import { SkeletonText } from '../ds/skeleton';
import { ProblemBanner, WithCode } from '../sending-parts';
import { readiness, type Fix, type LayoutRow } from './readiness';
import type { Simulation } from './simulated-steps';
import { samplePayload } from './steps';
import styles from './trigger-panel.module.css';

const samplePerson = {
  subscriber_id: 'sample',
  first_name: 'Awa',
  last_name: 'Sample',
  email: 'awa@example.com',
  phone: '+2250100000000',
  locale: base,
};

export type Dictionary = { locale: string; entries: Entries };
export function missingTexts(dictionaries: Dictionary[]) {
  const words = Object.keys(dictionaries.find(({ locale }) => locale === base)?.entries ?? {});
  return dictionaries
    .filter(({ locale }) => locale !== base)
    .map(({ locale, entries }) => ({
      locale,
      missing: words.filter((key) => !entries[key]).length,
    }));
}

function useReadiness(id: string, workflow: Workflow, revision: number) {
  const place = encodeURIComponent(id);
  const payload = samplePayload(workflow.payloadSchema);
  const simulation = useQuery({
    queryKey: ['api', `platform/workflows/${place}/simulate`, revision, payload],
    queryFn: () =>
      api<Simulation>(`platform/workflows/${place}/simulate`, 'POST', {
        subscriber: samplePerson,
        payload,
      }),
    retry: false,
  });
  const integrations = useApi<{ data: Integration[] }>('integrations');
  const dictionaries = useApi<Dictionary[]>(`translations/${place}`);
  const layouts = useApi<LayoutRow[]>('layouts');
  const { error } = simulation;
  const refused = error instanceof ApiError && error.status === 422 ? error.message : undefined;
  return {
    pending: simulation.isPending || integrations.isPending,
    error: refused ? integrations.error : (error ?? integrations.error),
    retry: () => {
      void simulation.refetch();
      void integrations.refetch();
    },
    problems: readiness({
      workflow,
      simulation: simulation.data,
      refused,
      integrations: integrations.data?.data,
      languages: missingTexts(dictionaries.data ?? []),
      layouts: layouts.data,
    }),
  };
}

export function ReadinessCard({
  id,
  workflow,
  revision,
  onFix,
}: {
  id: string;
  workflow: Workflow;
  revision: number;
  onFix: (fix: Fix) => void;
}) {
  const { pending, error, retry, problems } = useReadiness(id, workflow, revision);
  const stops = problems.filter((problem) => problem.stops);
  const failing = stops.filter(({ key }) => key.startsWith('step:')).length;
  const verdict =
    stops.length > failing
      ? 'Not ready to run'
      : failing
        ? `${failing} ${failing === 1 ? 'step' : 'steps'} would fail`
        : problems.length
          ? 'Ready to run, with something to look at'
          : 'Ready to run';
  return (
    <SectionCard
      role="region"
      aria-label="Ready to run"
      title={pending || error ? 'Ready to run?' : verdict}
      description="Flare went through the saved version with a sample person. Nothing was sent."
      data-tour="workflows-ready"
    >
      {pending ? (
        <SkeletonText lines={3} />
      ) : error ? (
        <ProblemBanner title="The check did not run" error={error} onRetry={retry} />
      ) : problems.length ? (
        <ul className={styles.problems}>
          {problems.map(({ key, title, text, fix, stops: blocking }) => (
            <li key={key} data-stops={blocking || undefined}>
              {blocking ? (
                <CircleAlert size={18} aria-label="Stops messages" />
              ) : (
                <TriangleAlert size={18} aria-label="Worth a look" />
              )}
              <span className={styles.problemWords}>
                <strong>{title}</strong>
                <span>
                  <WithCode text={text} />
                </span>
              </span>
              {fix && (
                <Button
                  size="sm"
                  variant="outline"
                  href={fix.href}
                  onClick={fix.href ? undefined : () => onFix(fix)}
                >
                  {fix.label}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.good}>
          <CircleCheck size={18} aria-hidden="true" />
          Every step has what it needs.
        </p>
      )}
    </SectionCard>
  );
}

'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { api, useApi, type WorkflowRow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { ApiRequestButton } from '../api-request';
import { SectionCard } from '../ds/page-layout';
import { SkeletonRow, SkeletonSwap } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import { ProblemBanner } from '../sending-parts';
import { kindName } from '../workflows/steps';
import styles from './people.module.css';
import { allChannels, PreferenceGrid, type PreferenceRow } from './preference-grid';
import { preferenceSource } from './run-words';

const every = 'every workflow';

type Preferences = {
  global: Record<string, boolean>;
  workflows: {
    workflowId: string;
    name: string;
    resolved: Record<string, { enabled: boolean; source: string; why: string }>;
  }[];
};

export function PersonPreferences({ id, writable }: { id: string; writable: boolean }) {
  const path = `subscribers/${encodeURIComponent(id)}/preferences`;
  const client = useQueryClient();
  const query = useApi<Preferences>(path);
  const workflows = useApi<{ data: WorkflowRow[] }>('workflows?limit=100');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const steps = new Map(
    workflows.data?.data.map((row) => [
      row.identifier,
      new Set(row.definition.steps.map(({ type }) => type)),
    ]),
  );
  const saved = query.data;
  const always = (workflows.data?.data ?? []).filter(({ definition }) => definition.critical);
  const rows: PreferenceRow[] = saved
    ? [
        {
          id: every,
          name: 'Every workflow',
          detail: `Applies to the ${saved.workflows.length} below, unless a workflow has a choice of its own.`,
          channels: Object.fromEntries(
            allChannels.map((channel) => [channel, saved.global[channel] ?? true]),
          ),
        },
        ...saved.workflows.map(({ workflowId, name, resolved }) => {
          const used = allChannels.filter(
            (channel) => resolved[channel] && (steps.get(workflowId)?.has(channel) ?? true),
          );
          const off = used.filter((channel) => !resolved[channel]!.enabled);
          return {
            id: workflowId,
            name,
            href: hrefOf('workflow', { id: workflowId }),
            detail: off
              .map(
                (channel) =>
                  `${kindName(channel)} off: ${preferenceSource[resolved[channel]!.source] ?? resolved[channel]!.why}`,
              )
              .join('. '),
            channels: Object.fromEntries(
              used.map((channel) => [channel, resolved[channel]!.enabled]),
            ),
          };
        }),
      ]
    : [];
  const change = async (row: PreferenceRow, channel: string, enabled: boolean) => {
    const own = saved!.workflows.find(({ workflowId }) => workflowId === row.id);
    const kept = own
      ? Object.fromEntries(
          Object.entries(own.resolved)
            .filter(([, { source }]) => source === 'subscriber workflow')
            .map(([key, value]) => [key, value.enabled]),
        )
      : saved!.global;
    setBusy(true);
    setProblem(undefined);
    try {
      await api(path, 'PUT', {
        ...(own && { workflowId: row.id }),
        channels: { ...kept, [channel]: enabled },
      });
      await query.refetch();
      await client.invalidateQueries({ queryKey: ['inbox', id] });
    } catch (error) {
      setProblem(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SectionCard
      title="Channel preferences"
      description="What this person agreed to receive. A choice for one workflow wins over the choice for every workflow."
      action={
        <ApiRequestButton
          title="Change a preference with the API"
          description="Call it from your own settings page. It replaces the choice for this workflow, so send every channel. Leave workflowId out to change the choice for every workflow. The browser of this person can do the same with their inbox token, at /inbox/preferences."
          call={{
            method: 'PUT',
            path: `/v1/subscribers/${encodeURIComponent(id)}/preferences`,
            body: {
              ...(rows[1] && { workflowId: rows[1].id }),
              channels: (rows[1] ?? rows[0])?.channels ?? { email: false },
            },
          }}
        />
      }
      data-tour="subscribers-preferences"
    >
      <div className={styles.fields}>
        <ProblemBanner
          title={query.error ? 'The preferences did not load' : 'The preference was not saved'}
          error={query.error ?? problem}
          busy={query.isFetching}
          onRetry={query.error ? () => void query.refetch() : undefined}
        />
        <SkeletonSwap
          loading={query.isPending}
          label="Loading preferences"
          skeleton={
            <>
              <SkeletonRow columns={4} />
              <SkeletonRow columns={4} />
            </>
          }
        >
          {saved && (
            <PreferenceGrid
              label="Channel preferences"
              rows={rows}
              channels={allChannels}
              writable={writable}
              busy={busy}
              onChange={(row, channel, enabled) => void change(row, channel, enabled)}
            />
          )}
        </SkeletonSwap>
        {always.length > 0 && (
          <p className={styles.quiet}>
            {'Critical, so always sent: '}
            {always.map(({ identifier, definition }, index) => (
              <Fragment key={identifier}>
                {index > 0 && ', '}
                <TextLink href={hrefOf('workflow', { id: identifier })}>{definition.name}</TextLink>
              </Fragment>
            ))}
          </p>
        )}
      </div>
    </SectionCard>
  );
}

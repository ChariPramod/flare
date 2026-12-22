'use client';
import { useState } from 'react';
import type { Session } from '../lib/api';
import { useApi } from '../lib/api';
import { Button } from './ds/button';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody, SectionCard } from './ds/page-layout';
import { SkeletonCard, SkeletonSwap } from './ds/skeleton';
import { Switch } from './ds/switch';
import { TextLink } from './ds/text-link';
import { message, ProblemBanner } from './sending-parts';
import { EnvironmentContents } from './settings/environment-contents';
import type { ComparedEnvironment } from './settings/environment-rows';
import { EnvironmentTable } from './settings/environment-table';
import { environmentRename, RenameDialog, type Renaming } from './settings/rename-dialog';
import { useSwitchEnvironment } from './settings/switch-environment';
import { mayManage } from './settings/use-settings';
import parts from './settings/settings-parts.module.css';

export function EnvironmentSettings({ session }: { session: Session }) {
  const query = useApi<ComparedEnvironment[]>('environments');
  const { open, switching, problem } = useSwitchEnvironment(session);
  const [onlyDifferent, setOnlyDifferent] = useState(false);
  const [renaming, setRenaming] = useState<Renaming>();
  const here = session.principal.environmentId;
  const manager = mayManage(session.principal.role);
  return (
    <PageBody>
      <PageHeader
        title="Environments"
        description="Try things in one environment, send for real from the other. Each has its own domains, API keys, contacts and emails."
      />
      {query.data && (
        <ProblemBanner
          title="Environments could not be refreshed"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      <ProblemBanner title="The environment was not switched" error={problem} />
      <SkeletonSwap
        loading={query.isPending}
        label="Loading environments"
        skeleton={<SkeletonCard lines={10} />}
      >
        {query.error && !query.data ? (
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
          <SectionCard
            role="region"
            aria-label="Side by side"
            title="Side by side"
            data-tour="environments-compare"
            action={
              <Switch
                size="sm"
                label="Only what differs"
                checked={onlyDifferent}
                onCheckedChange={setOnlyDifferent}
              />
            }
            link={{ label: 'Copy settings between them', href: '/settings/code#copy' }}
          >
            <EnvironmentTable
              environments={query.data ?? []}
              here={here}
              onlyDifferent={onlyDifferent}
              switching={switching}
              onOpen={(id) => void open(id, '/environments')}
              onRename={
                manager ? (environment) => setRenaming(environmentRename(environment)) : undefined
              }
            />
          </SectionCard>
        )}
      </SkeletonSwap>
      <EnvironmentContents here={here} />
      <SectionCard
        role="region"
        aria-label="What is different about Production"
        title="What is different about Production"
        data-tour="environments-rules"
      >
        <ul className={parts.points}>
          <li>
            Templates, campaign content, automations and workflows are edited in Development. An
            owner or an admin publishes them.
          </li>
          <li>
            A domain also needs a recent proof that its mail server works before it can send. The
            page of the <TextLink href="/domains">domain</TextLink> shows it.
          </li>
          <li>
            Contacts, suppressions, webhooks and API keys are never copied. Create them there.
          </li>
          <li>It keeps its name, because the name switches these checks on.</li>
        </ul>
      </SectionCard>
      <RenameDialog renaming={renaming} onClose={() => setRenaming(undefined)} />
    </PageBody>
  );
}

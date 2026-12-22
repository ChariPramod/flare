'use client';

import { Code } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ApiRequestDialog } from '../api-request';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { Segment, Segmented } from '../ds/segmented';
import { writeAddress } from '../sending-list';
import { ProblemBanner } from '../sending-parts';
import { useActivityFilter, useWorkflowNames, type ActivityView } from './activity-filters';
import { EventList } from './event-list';
import { EveryRun } from './every-run';
import { RunDetail } from './run-detail';
import { TriggerDetail } from './trigger-detail';
import { TriggerList } from './trigger-list';

const texts: Record<ActivityView, string> = {
  triggers:
    'Follow a notification from its trigger to each person, and see why someone did not get it.',
  people: 'One run for each person a workflow wrote to, and how it went for them.',
  events: 'Everything that happened in this environment, and who or what did it.',
};

export function ActivityPage({ id, writable = true }: { id?: string; writable?: boolean }) {
  const params = useSearchParams();
  const workflow = params.get('workflow') ?? '';
  if (!id) return <ActivityList />;
  return workflow ? (
    <RunDetail key={id} id={id} workflow={workflow} writable={writable} />
  ) : (
    <TriggerDetail key={id} id={id} writable={writable} />
  );
}

function ActivityList() {
  const params = useSearchParams();
  const asked = params.get('view');
  const view: ActivityView = asked === 'people' || asked === 'events' ? asked : 'triggers';
  const [code, setCode] = useState(false);
  const { triggers, runs } = useActivityFilter();
  const workflows = useWorkflowNames().query;
  return (
    <PageBody>
      <PageHeader
        title="Activity feed"
        description={texts[view]}
        actions={
          view === 'events'
            ? []
            : [{ label: 'API request', icon: <Code size={16} />, onSelect: () => setCode(true) }]
        }
        controls={
          <Segmented
            data-tour="activity-view"
            label="Show"
            value={view}
            onValueChange={(next) =>
              writeAddress(
                '',
                {
                  view: next === 'triggers' ? '' : next,
                  ...{ status: '', channel: '', kind: '', topic: '', integration: '' },
                  ...{ page: '', after: '' },
                },
                'push',
              )
            }
          >
            <Segment value="triggers">Triggers</Segment>
            <Segment value="people">People</Segment>
            <Segment value="events">Events</Segment>
          </Segmented>
        }
      />
      {view !== 'events' && (
        <ProblemBanner
          title="The workflow names did not load"
          error={workflows.error}
          busy={workflows.isFetching}
          onRetry={() => void workflows.refetch()}
        />
      )}
      {view === 'events' ? <EventList /> : view === 'triggers' ? <TriggerList /> : <EveryRun />}
      <ApiRequestDialog
        open={code}
        onOpenChange={setCode}
        title={
          view === 'people' ? 'Read these runs with the API' : 'Read these triggers with the API'
        }
        description="The filters of this page are in the request."
        call={view === 'people' ? runs : triggers}
      />
    </PageBody>
  );
}

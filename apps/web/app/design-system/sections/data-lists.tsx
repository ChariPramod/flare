'use client';

import {
  Eye,
  Globe,
  KeyRound,
  Mail,
  MoreHorizontal,
  Plus,
  Send,
  UserPlus,
  Webhook,
} from 'lucide-react';
import { useState } from 'react';
import { ActivityFeed, type ActivityItem } from '../../../components/ds/activity-feed';
import { Avatar } from '../../../components/ds/avatar';
import { Badge, StatusPill } from '../../../components/ds/badge';
import { Button, IconButton } from '../../../components/ds/button';
import { Card, CardHeader } from '../../../components/ds/card';
import { DataList, DataListItem } from '../../../components/ds/data-list';
import { EventTimeline, TimelineEvent } from '../../../components/ds/event-timeline';
import { KeyValue, KeyValueList } from '../../../components/ds/key-value-list';
import { formatNumber } from '../../../components/ds/motion';
import { Specimen, State } from '../specimen';
import { CampaignActions } from './data-campaigns';
import { campaigns, statuses, type Campaign } from './data-sample';
import styles from './data.module.css';
import { Themes } from './display-themes';

const keys = (
  <DataList
    title="API keys"
    count={2}
    action={
      <Button size="xs" variant="outline" leading={<Plus aria-hidden="true" />}>
        New key
      </Button>
    }
  >
    {[
      ['Production server', 'flare_live_7f3c…', 'Used today'],
      ['Local tests', 'flare_test_a1b2…', 'Never used'],
    ].map(([name, prefix, used]) => (
      <DataListItem
        key={name}
        leading={<KeyRound aria-hidden="true" />}
        title={name}
        detail={<span className={styles.mono}>{prefix}</span>}
        value={used}
        action={
          <IconButton label={`More for ${name}`} size="xs">
            <MoreHorizontal size={16} aria-hidden="true" />
          </IconButton>
        }
      />
    ))}
  </DataList>
);

const facts = (row: Campaign) => {
  if (row.opened !== null && row.clicked !== null) {
    return `${formatNumber(row.people)} sent · ${row.opened}% opened · ${row.clicked}% clicked`;
  }
  return row.people ? `${formatNumber(row.people)} people · ${row.list}` : 'No list chosen yet';
};
const campaignPill = ({ status }: Campaign) => (
  <StatusPill tone={statuses[status].tone}>{statuses[status].label}</StatusPill>
);

const incoming: Omit<ActivityItem, 'id' | 'time'>[] = [
  { icon: <Eye />, text: 'Nadia Ferro opened October product update' },
  { icon: <UserPlus />, text: 'New contact in Newsletter' },
  {
    icon: <Send />,
    text: (
      <>
        <strong>Leo Brandt</strong> sent a test email
      </>
    ),
  },
];
const settled: ActivityItem[] = [
  { id: 'domain', icon: <Globe />, text: 'mail.northwind.example was verified', time: '14:02' },
  { id: 'key', icon: <KeyRound />, text: 'Maya Okafor created an API key', time: '13:20' },
  {
    id: 'hook',
    icon: <Webhook />,
    text: 'Webhook failed 3 times',
    time: '11:47',
    failed: true,
  },
];

function LiveList() {
  const [state, setState] = useState({ items: settled, turn: 0 });
  const arrive = () =>
    setState(({ items, turn }) => ({
      items: [
        {
          ...incoming[turn % incoming.length]!,
          id: `live-${turn}`,
          time: `14:${String((turn % 56) + 3).padStart(2, '0')}`,
        },
        ...items,
      ],
      turn: turn + 1,
    }));
  const leave = (index: number) =>
    setState(({ items, turn }) => ({ items: items.filter((_, at) => at !== index), turn }));
  return (
    <div className={styles.stack}>
      <ActivityFeed groups={[{ label: 'Today', items: state.items }]} />
      <div className={styles.controls}>
        <Button size="sm" variant="outline" onClick={arrive}>
          A row arrives
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={state.items.length < 2}
          onClick={() => leave(1)}
        >
          The second row leaves
        </Button>
      </div>
    </div>
  );
}

function LiveEmail() {
  const [step, setStep] = useState(1);
  const events = [
    { name: 'Sent', detail: 'From mail.northwind.example', time: '10:02', tone: 'faint' },
    { name: 'Delivered', detail: 'hollowoak.example took it in 1.8s', time: '10:02', tone: 'sage' },
    { name: 'Opened', detail: 'In a mail app on a phone', time: '10:47', tone: 'sage' },
    { name: 'Clicked', detail: 'northwind.example/whats-new', time: '10:47', tone: 'sage' },
  ] as const;
  return (
    <Card>
      <CardHeader
        title="nadia@hollowoak.example"
        action={
          <Button
            size="xs"
            variant="outline"
            disabled={step === events.length}
            onClick={() => setStep(step + 1)}
          >
            Next event
          </Button>
        }
      />
      <EventTimeline>
        {events
          .slice(0, step)
          .map((event, index) => (
            <TimelineEvent
              key={event.name}
              {...event}
              exactTime={`Oct 21, 2026, ${event.time}:14 UTC`}
              current={index === step - 1}
              arrived={index > 0}
            />
          ))
          .toReversed()}
      </EventTimeline>
    </Card>
  );
}

export function DataLists() {
  return (
    <>
      <Specimen
        title="Data list"
        description="For things you open one at a time. The whole row is the link."
        motion="row hover 100ms ease-soft"
        layout="block"
      >
        <div className={styles.stack}>
          <DataList title="Campaigns" count={6}>
            {campaigns.slice(0, 6).map((row) => (
              <DataListItem
                key={row.id}
                href="#data-list"
                title={row.name}
                badge={row.test && <Badge variant="outline">A/B test</Badge>}
                detail={<span className={styles.mono}>{facts(row)}</span>}
                status={campaignPill(row)}
                value={row.when}
                action={<CampaignActions name={row.name} />}
              />
            ))}
          </DataList>
          <Themes>
            <DataList title="Sent and planned" count={3}>
              {campaigns.slice(0, 3).map((row) => (
                <DataListItem
                  key={row.id}
                  href="#data-list"
                  title={row.name}
                  badge={row.test && <Badge variant="outline">A/B test</Badge>}
                  detail={row.list}
                  status={campaignPill(row)}
                />
              ))}
            </DataList>
            {keys}
          </Themes>
          <div className={styles.states}>
            {(['Rest', 'Hover', 'Focus'] as const).map((label) => (
              <State
                key={label}
                label={label}
                force={label === 'Rest' ? undefined : label === 'Hover' ? 'hover' : 'focus-visible'}
              >
                <div className={styles.card}>
                  <DataList aria-label={label}>
                    <DataListItem
                      href="#data-list"
                      leading={<Avatar name="Ines Duarte" decorative />}
                      title="Ines Duarte"
                      detail="ines@northwind.example"
                      value="Editor"
                    />
                  </DataList>
                </div>
              </State>
            ))}
          </div>
        </div>
      </Specimen>
      <Specimen
        title="Live list"
        description="Rows that come and go while you watch."
        motion="in 250ms ease-panel, tint 1.2s · out: fade and 4px rise 150ms, then the gap closes 200ms"
        layout="block"
        replay
      >
        <Themes>
          <LiveList />
        </Themes>
      </Specimen>
      <Specimen
        title="Activity feed with tiles"
        description="The same feed with each icon in a tile, as on Home."
        layout="block"
      >
        <Themes>
          <ActivityFeed icons="tile" groups={[{ label: 'Today', items: settled }]} />
        </Themes>
      </Specimen>
      <Specimen
        title="Email timeline"
        description="What happened to one email. Point at a time for the exact moment."
        motion="a new event opens in 250ms ease-panel · tint 1.2s"
        layout="block"
        replay
      >
        <Themes>
          <LiveEmail />
          <Card>
            <CardHeader title="amara@brightmoor.example" />
            <EventTimeline>
              <TimelineEvent
                name="Bounced"
                detail="550 5.1.1 No such address"
                time="14:02:20"
                tone="red"
                current
              />
              <TimelineEvent
                name="Delayed"
                detail="No answer, tried 3 more times"
                time="11:02:19"
                tone="amber"
              />
              <TimelineEvent name="Sent" detail="From mail.northwind.example" time="10:02:14" />
            </EventTimeline>
          </Card>
          <Card>
            <CardHeader title="owen@fernhill.example" />
            <EventTimeline>
              <TimelineEvent name="Opened" detail="Not yet" pending />
              <TimelineEvent name="Delivered" detail="Waiting for fernhill.example" pending />
              <TimelineEvent
                name="Sent"
                detail="From mail.northwind.example"
                time="10:02:14"
                tone="blue"
                current
              />
            </EventTimeline>
          </Card>
        </Themes>
      </Specimen>
      <Specimen
        title="Facts"
        description="Labels beside their values. Under 480px the label goes above."
        layout="block"
      >
        <div className={styles.facts}>
          {[undefined, styles.phone].map((width, index) => (
            <Card key={index} className={width} style={{ paddingBlock: 'var(--spacing-1)' }}>
              <KeyValueList>
                <KeyValue label="From">hello@mail.northwind.example</KeyValue>
                <KeyValue label="Message" mono copy="em_01JF7Q2M8XKD4T9B">
                  em_01JF7Q2M8XKD4T9B
                </KeyValue>
                <KeyValue label="Sent by">
                  <span className={styles.person}>
                    <Mail size={14} aria-hidden="true" /> Maya Okafor
                  </span>
                </KeyValue>
              </KeyValueList>
            </Card>
          ))}
        </div>
      </Specimen>
    </>
  );
}

'use client';

import { Globe, KeyRound, Mail, Send, UserPlus, Webhook } from 'lucide-react';
import { useState } from 'react';
import { ActivityFeed, type ActivityGroup } from '../../../components/ds/activity-feed';
import { Breadcrumb } from '../../../components/ds/breadcrumb';
import { Button } from '../../../components/ds/button';
import { Card } from '../../../components/ds/card';
import { CodeBlock } from '../../../components/ds/code-block';
import { EventTimeline, TimelineEvent } from '../../../components/ds/event-timeline';
import { KeyValue, KeyValueList } from '../../../components/ds/key-value-list';
import { StatusRow } from '../../../components/ds/status-row';
import { Specimen, State } from '../specimen';
import { Themes } from './display-themes';
import styles from './display.module.css';

export const feed: ActivityGroup[] = [
  {
    label: 'Today',
    items: [
      { id: 'domain', icon: <Globe />, text: 'Domain verified', time: '14:02' },
      { id: 'key', icon: <KeyRound />, text: 'API key created', time: '13:20' },
      {
        id: 'hook',
        icon: <Webhook />,
        text: 'Webhook failed 3 times',
        time: '11:47',
        failed: true,
      },
    ],
  },
  {
    label: 'Yesterday',
    items: [
      {
        id: 'sent',
        icon: <Send />,
        text: (
          <>
            <strong>October product update</strong> went out to 8,240 contacts
          </>
        ),
        time: '16:30',
      },
      {
        id: 'joined',
        icon: <UserPlus />,
        text: (
          <>
            <strong>Ines Duarte</strong> joined
          </>
        ),
        time: '10:05',
      },
    ],
  },
  {
    label: 'This week',
    items: [{ id: 'test', icon: <Mail />, text: 'Test email sent', time: 'Mon' }],
  },
];
const arrivals = [
  {
    icon: <Mail />,
    text: (
      <>
        <strong>Leo Brandt</strong> sent a test email
      </>
    ),
  },
  { icon: <UserPlus />, text: 'New contact in Newsletter' },
  {
    icon: <Send />,
    text: (
      <>
        <strong>Welcome to Northwind</strong> is scheduled for Thu 14:30
      </>
    ),
  },
];

function LiveFeed() {
  const [added, setAdded] = useState<ActivityGroup['items']>([]);
  const add = () => {
    const next = arrivals[added.length % arrivals.length]!;
    const minute = String(3 + added.length).padStart(2, '0');
    setAdded([{ ...next, id: `added-${added.length}`, time: `14:${minute}` }, ...added]);
  };
  const [today, ...rest] = feed;
  return (
    <div className={styles.stack}>
      <ActivityFeed groups={[{ ...today!, items: [...added, ...today!.items] }, ...rest]} />
      <div className={styles.controls}>
        <Button size="sm" variant="outline" onClick={add} disabled={added.length > 55}>
          Something happens
        </Button>
      </div>
    </div>
  );
}

export const domainRows = (
  <>
    <StatusRow tone="sage" name="mail.northwind.example" status="Verified" />
    <StatusRow tone="amber" name="news.northwind.example" status="Pending" />
    <StatusRow tone="red" name="old.northwind.example" status="Failed" />
  </>
);

const code = `curl https://api.flare.example/v1/emails \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "from": "hello@mail.northwind.example", "to": "maya@northwind.example", "subject": "Welcome to Northwind" }'`;

export function DisplayLists() {
  return (
    <>
      <Specimen
        title="Status row"
        description="A thing, and the word for how it is doing."
        motion="link row hover: fill in 100ms ease-soft"
        layout="block"
      >
        <Themes>
          <Card>
            <div className={styles.bleed}>{domainRows}</div>
          </Card>
        </Themes>
        <div className={styles.row} style={{ marginTop: 'var(--spacing-5)' }}>
          {([undefined, 'hover', 'focus-visible'] as const).map((force) => (
            <State key={force ?? 'rest'} label={force ?? 'rest'} force={force}>
              <div className={styles.panel}>
                <StatusRow
                  href="#status-row"
                  tone="sage"
                  name="mail.northwind.example"
                  status="Verified"
                />
              </div>
            </State>
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Key and value list"
        description="Facts about one thing. Hover or tab to a row to copy its value."
        layout="block"
      >
        <Themes>
          <Card style={{ paddingBlock: 'var(--spacing-1)' }}>
            <KeyValueList>
              <KeyValue label="Domain">mail.northwind.example</KeyValue>
              <KeyValue label="Message" mono copy="em_01JF7Q2M8XKD4T9B">
                em_01JF7Q2M8XKD4T9B
              </KeyValue>
              <KeyValue label="Record" mono copy="flare._domainkey.mail.northwind.example">
                flare._domainkey.mail.northwind.example
              </KeyValue>
              <KeyValue label="Added by">Maya Okafor</KeyValue>
            </KeyValueList>
          </Card>
        </Themes>
      </Specimen>
      <Specimen
        title="Event timeline"
        description="What happened to one email, in order."
        layout="block"
      >
        <Themes>
          <Card>
            <EventTimeline>
              <TimelineEvent name="Sent" detail="From mail.northwind.example" time="10:02:14" />
              <TimelineEvent name="Delivered" detail="Not yet" pending />
              <TimelineEvent name="Opened" detail="Not yet" pending />
            </EventTimeline>
          </Card>
          <Card>
            <EventTimeline>
              <TimelineEvent name="Queued" time="14:02:10" />
              <TimelineEvent name="Sent" time="14:02:11" tone="blue" />
              <TimelineEvent
                name="Delivered"
                detail="Accepted by mx.northwind.example"
                time="14:02:13"
                tone="sage"
              />
              <TimelineEvent name="Opened" time="14:09:41" tone="sage" />
              <TimelineEvent
                name="Bounced"
                detail="The second address does not exist"
                time="14:10:02"
                tone="red"
              />
            </EventTimeline>
          </Card>
        </Themes>
      </Specimen>
      <Specimen
        title="Activity feed"
        description="What people and the system did. Press the button to see a row arrive."
        motion="a new row opens in 250ms ease-panel · soft tint for 1.2s"
        replay
        layout="block"
      >
        <Themes>
          <LiveFeed />
        </Themes>
      </Specimen>
      <Specimen title="Breadcrumb" description="Where you are, and the way back." layout="block">
        <Themes>
          <Breadcrumb
            items={[
              { label: 'Campaigns', href: '#breadcrumb' },
              { label: 'October product update' },
            ]}
          />
          <Breadcrumb
            items={[
              { label: 'Settings', href: '#breadcrumb' },
              { label: 'Domains', href: '#breadcrumb' },
              { label: 'mail.northwind.example' },
            ]}
          />
        </Themes>
      </Specimen>
      <Specimen
        title="Code block"
        description="Code to copy. Long lines scroll sideways."
        motion="copy to check: out 150ms, in 200ms ease-out · held 2s"
        layout="block"
      >
        <Themes>
          <CodeBlock language="Shell" code={code} />
        </Themes>
      </Specimen>
    </>
  );
}

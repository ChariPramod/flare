'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';
import { ActivityFeed } from '../../../components/ds/activity-feed';
import { AnnouncementCard } from '../../../components/ds/announcement-card';
import { AvatarStack } from '../../../components/ds/avatar';
import { Badge, StatusPill, type Tone } from '../../../components/ds/badge';
import { Button } from '../../../components/ds/button';
import {
  Card,
  CardFooter,
  CardHeader,
  Tray,
  TrayCards,
  TrayFooter,
  TrayHeader,
} from '../../../components/ds/card';
import { KeyValue, KeyValueList } from '../../../components/ds/key-value-list';
import { RingProgressCard } from '../../../components/ds/progress-ring';
import { SegmentedProgress } from '../../../components/ds/segmented-progress';
import { Specimen } from '../specimen';
import { TimeChoice } from './display-cards';
import { domainRows, feed } from './display-lists';
import { people } from './display-marks';
import styles from './display.module.css';

type Campaign = {
  name: string;
  list: string;
  status: string;
  tone: Tone;
  live?: boolean;
  number: string;
  unit: string;
  figures: [string, string][];
  team: number;
};
const campaigns: Campaign[] = [
  {
    name: 'October product update',
    list: 'Newsletter',
    status: 'Sent',
    tone: 'sage',
    number: '45.2%',
    unit: 'opened',
    figures: [
      ['Sent', '8,240'],
      ['Clicked', '1,013'],
      ['Bounced', '0.4%'],
    ],
    team: 6,
  },
  {
    name: 'Autumn sale, last call',
    list: 'Customers',
    status: 'Sending',
    tone: 'amber',
    live: true,
    number: '1,204',
    unit: 'of 3,120 sent',
    figures: [
      ['Opened', '318'],
      ['Clicked', '96'],
      ['Bounced', '0.2%'],
    ],
    team: 3,
  },
  {
    name: 'Webinar invitation',
    list: 'Beta testers',
    status: 'Scheduled',
    tone: 'blue',
    number: '412',
    unit: 'contacts',
    figures: [
      ['Day', 'Mon'],
      ['Time', '09:00'],
      ['Test', 'A/B'],
    ],
    team: 2,
  },
];

function Board() {
  const [setup, setSetup] = useState(true);
  return (
    <div className={styles.board}>
      <div className={styles.column}>
        <Tray>
          <TrayHeader
            title="Campaigns this week"
            description="Northwind Studio"
            action={
              <Button size="sm" variant="primary" leading={<Plus />}>
                New campaign
              </Button>
            }
          />
          <TrayCards>
            {campaigns.map((campaign) => (
              <Card key={campaign.name} href="#in-use">
                <CardHeader
                  title={campaign.name}
                  description={campaign.list}
                  action={
                    <StatusPill tone={campaign.tone} live={campaign.live}>
                      {campaign.status}
                    </StatusPill>
                  }
                />
                <div className={styles.big}>
                  {campaign.number}
                  <small>{campaign.unit}</small>
                </div>
                <div className={styles.figures}>
                  {campaign.figures.map(([label, value]) => (
                    <span key={label}>
                      <small>{label}</small>
                      <b>{value}</b>
                    </span>
                  ))}
                </div>
                <CardFooter>
                  <AvatarStack people={people.slice(0, campaign.team)} size="sm" />
                  <span>Edited 2h ago</span>
                </CardFooter>
              </Card>
            ))}
          </TrayCards>
          <TrayFooter>
            <span>3 of 12 campaigns</span>
            <span>Updated just now</span>
          </TrayFooter>
        </Tray>
        <div className={styles.pair}>
          <Tray>
            <TrayHeader title="Best time to send" description="From the last 30 days" />
            <TimeChoice />
          </Tray>
          <Tray>
            <TrayHeader
              title="Domains"
              description="Addresses you send from"
              action={<Badge tone="amber">1 pending</Badge>}
            />
            <Card className={styles.fill} style={{ paddingBlock: 'var(--spacing-2)' }}>
              <div className={styles.bleed}>{domainRows}</div>
            </Card>
          </Tray>
        </div>
        <Card>
          <CardHeader
            title="mail.northwind.example"
            description="Added by Maya Okafor"
            action={
              <StatusPill tone="sage" live>
                Healthy
              </StatusPill>
            }
          />
          <KeyValueList>
            <KeyValue label="Record" mono copy="flare._domainkey.mail.northwind.example">
              flare._domainkey.mail.northwind.example
            </KeyValue>
            <KeyValue label="Value" mono copy="dkim.flare.example">
              dkim.flare.example
            </KeyValue>
          </KeyValueList>
        </Card>
      </div>
      <div className={styles.column}>
        <Card style={{ padding: 'var(--spacing-2)' }}>
          <ActivityFeed groups={feed} />
        </Card>
        {setup && (
          <AnnouncementCard
            compact
            chip="Setup · 3 of 4"
            action="Verify domain"
            onDismiss={() => setSetup(false)}
          >
            Verify your domain to send from your own address.
          </AnnouncementCard>
        )}
        <RingProgressCard
          href="#in-use"
          value={75}
          title="Finish setting up"
          detail="3 of 4 done"
        />
        <Card style={{ padding: 'var(--spacing-3)' }}>
          <SegmentedProgress label="Verify your domain" done={3} total={4} />
        </Card>
      </div>
    </div>
  );
}

export function DisplayInUse() {
  return (
    <Specimen
      title="In use"
      description="These pieces together, the way a page uses them. Switch the theme to see the other side."
      replay
      layout="block"
    >
      <Board />
    </Specimen>
  );
}

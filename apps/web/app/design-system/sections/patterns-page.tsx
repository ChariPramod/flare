'use client';

import {
  Copy,
  Eye,
  FileText,
  Filter,
  Mail,
  MousePointerClick,
  Send,
  Terminal,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { ActivityFeed } from '../../../components/ds/activity-feed';
import { Badge, StatusPill } from '../../../components/ds/badge';
import { Button, IconButton } from '../../../components/ds/button';
import { CodeCallout } from '../../../components/ds/code-callout';
import { FilterChip, FilterChips } from '../../../components/ds/filter-chip';
import { KeyValue, KeyValueList } from '../../../components/ds/key-value-list';
import {
  PageBody,
  PageColumns,
  PageSection,
  SectionCard,
  StatRow,
} from '../../../components/ds/page-layout';
import { PageHeader } from '../../../components/ds/page-header';
import { SearchField } from '../../../components/ds/search-field';
import { SkeletonRow } from '../../../components/ds/skeleton';
import { StatTile } from '../../../components/ds/stat-tile';
import { Tab, TabPanel, Tabs, TabsList } from '../../../components/ds/tabs';
import { TextLink } from '../../../components/ds/text-link';
import { Specimen } from '../specimen';
import { Phone, Themes } from './patterns-parts';
import styles from './patterns.module.css';

const here = '/design-system/patterns';

const curl = `curl "$FLARE_API_URL/emails" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "hello@mail.northwind.example",
    "to": "leo@northwind.example",
    "subject": "Welcome to Northwind",
    "html": "<p>Good to have you here.</p>"
  }'`;

const node = `import { FlareClient } from '@pareto-labs/flare-sdk';

const flare = new FlareClient({ baseUrl, apiKey, environmentId });

await flare.sendEmail({
  from: 'hello@mail.northwind.example',
  to: 'leo@northwind.example',
  subject: 'Welcome to Northwind',
  text: 'Good to have you here.',
}, 'welcome-leo');`;

const rust = `use flare_sdk::{Email, Flare};

let from = "hello@mail.northwind.example";
let email = Email::new(from, "leo@northwind.example")
    .subject("Welcome to Northwind")
    .html("<p>Good to have you here.</p>");

let flare = Flare::from_env()?;
flare.emails().send(email).await?;`;

function Stats() {
  return (
    <StatRow label="Results">
      <StatTile label="Delivered" value={8198} change={0.2} note="99.5% of 8,240 sent" />
      <StatTile label="Opened" value={3724} change={4.1} note="45.2% of sent" />
      <StatTile label="Clicked" value={1013} change={-0.8} note="12.3% of sent" />
      <StatTile
        label="Bounce rate"
        value={0.4}
        decimals={1}
        unit="%"
        change={-12.5}
        goodWhen="down"
        note="Fewer is better"
      />
    </StatRow>
  );
}

const links = [
  ['/changes', '612', '60.4%'],
  ['/planner', '274', '27.0%'],
  ['/help', '127', '12.6%'],
];

function TopLinks() {
  return (
    <SectionCard
      title="Top links"
      description="1,013 clicks on northwind.example"
      action={<Button size="sm">Export</Button>}
      link={{ label: 'See all links', href: here }}
      note="Updated 14:32"
      flush
    >
      <ul className={styles.rows}>
        {links.map(([link, clicks, share]) => (
          <li key={link}>
            <span>{link}</span>
            <b>{clicks}</b>
            <span className={styles.share}>{share}</span>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

function Details() {
  return (
    <SectionCard title="Details">
      <KeyValueList>
        <KeyValue label="Audience">Newsletter</KeyValue>
        <KeyValue label="From">Northwind Studio</KeyValue>
        <KeyValue label="Domain">
          <Badge tone="sage" dot>
            Verified
          </Badge>
        </KeyValue>
        <KeyValue label="Sent">Wed 21 Oct, 10:02</KeyValue>
      </KeyValueList>
    </SectionCard>
  );
}

function Activity() {
  return (
    <SectionCard title="Activity" link={{ label: 'See everything', href: here }}>
      <ActivityFeed
        groups={[
          {
            label: 'Today',
            items: [
              {
                id: 'click',
                icon: <MousePointerClick />,
                text: 'Ines Duarte clicked a link',
                time: '14:32',
              },
              { id: 'open', icon: <Eye />, text: 'Tom Whitaker opened it', time: '14:28' },
              { id: 'join', icon: <UserPlus />, text: 'Leo Brandt joined the list', time: '13:05' },
            ],
          },
        ]}
      />
    </SectionCard>
  );
}

function Callout() {
  return (
    <CodeCallout
      icon={<Terminal size={18} />}
      title="Send this from your code"
      description="The same email, one request. Pick your language and paste."
      samples={[
        { name: 'cURL', code: curl, language: 'bash' },
        { name: 'Node', code: node, language: 'ts' },
        { name: 'Rust', code: rust, language: 'rust' },
      ]}
      links={
        <>
          <TextLink href={here} arrow>
            Read the API guide
          </TextLink>
          <TextLink href={here} variant="quiet">
            Create an API key
          </TextLink>
        </>
      }
    />
  );
}

function WholePage() {
  return (
    <Tabs defaultValue="overview">
      <PageBody>
        <PageHeader
          headingLevel={3}
          breadcrumb={[
            { label: 'Campaigns', href: here },
            { label: 'October product update', href: here },
          ]}
          title="October product update"
          status={<StatusPill tone="sage">Sent</StatusPill>}
          description="Sent to Newsletter on Wed 21 Oct at 10:02."
          actions={[
            { label: 'Preview', icon: <Eye size={16} /> },
            { label: 'Duplicate', icon: <Copy size={16} /> },
            { label: 'Delete', icon: <Trash2 size={16} />, danger: true },
          ]}
          primary={{ label: 'Send again', icon: <Send size={16} /> }}
          tabs={
            <TabsList label="Campaign">
              <Tab value="overview">Overview</Tab>
              <Tab value="recipients" count={8240}>
                Recipients
              </Tab>
              <Tab value="content">Content</Tab>
            </TabsList>
          }
        />
        <TabPanel value="overview" className={styles.pagePanel}>
          <Stats />
          <PageColumns
            asideLabel="About this campaign"
            aside={
              <>
                <Details />
                <Activity />
              </>
            }
          >
            <SectionCard
              title="Recipients"
              description="8,240 people"
              link={{ label: 'See all recipients', href: here }}
              note="1–6 of 8,240"
              flush
            >
              <div className={styles.toolbar}>
                <SearchField label="Search recipients" placeholder="Search recipients" />
                <FilterChips label="Show">
                  <FilterChip defaultSelected>All</FilterChip>
                  <FilterChip>Opened</FilterChip>
                  <FilterChip>Clicked</FilterChip>
                </FilterChips>
                <IconButton label="More filters" variant="ghost" className={styles.toolbarEnd}>
                  <Filter aria-hidden="true" />
                </IconButton>
              </div>
              <div className={styles.placeholder} aria-hidden="true">
                {Array.from({ length: 6 }, (_, row) => (
                  <SkeletonRow key={row} columns={3} />
                ))}
              </div>
            </SectionCard>
            <TopLinks />
          </PageColumns>
        </TabPanel>
        <TabPanel value="recipients" className={styles.tabWords}>
          The full table goes here.
        </TabPanel>
        <TabPanel value="content" className={styles.tabWords}>
          The email goes here.
        </TabPanel>
      </PageBody>
    </Tabs>
  );
}

export function PageSpecimens() {
  return (
    <>
      <Specimen
        title="Stat row"
        description="Four numbers at most. Four across, then two by two, then one under the other."
        layout="block"
      >
        <Themes stacked>{() => <Stats />}</Themes>
      </Specimen>
      <Specimen
        title="Section blocks"
        description="The main thing on the left, what surrounds it on the right. A card has a title, one action and a way to see the rest."
        layout="block"
      >
        <Themes stacked>
          {() => (
            <PageSection
              headingLevel={3}
              title="How it did"
              description="Compared with your last 10 campaigns"
              action={
                <TextLink href={here} arrow>
                  Full report
                </TextLink>
              }
            >
              <PageColumns asideLabel="Details" aside={<Details />}>
                <TopLinks />
              </PageColumns>
            </PageSection>
          )}
        </Themes>
      </Specimen>
      <Specimen
        title="Developer callout"
        description="Next to anything a person can also do from code. The height stays the same whichever language is open."
        motion="pill slides 300ms spring-slide · code fades 150ms ease-soft"
        layout="block"
      >
        <Themes stacked>{() => <Callout />}</Themes>
      </Specimen>
      <Specimen
        title="Page skeleton"
        description="Everything above as one page: header, tabs, numbers, a card for the table, and an aside. The table and its toolbar are placeholders."
        layout="block"
      >
        {(['dark', 'light'] as const).map((theme) => (
          <div key={theme} data-theme={theme} className={styles.browser}>
            <div className={styles.browserBar}>
              <Mail size={16} aria-hidden="true" />
              Northwind Studio
              <FileText size={16} aria-hidden="true" />
              Campaigns
            </div>
            <WholePage />
          </div>
        ))}
      </Specimen>
      <Specimen
        title="Page skeleton on a phone"
        description="The same page at 390. Nothing is left out, only folded."
        layout="block"
      >
        <Themes>
          {() => (
            <Phone>
              <WholePage />
            </Phone>
          )}
        </Themes>
      </Specimen>
    </>
  );
}

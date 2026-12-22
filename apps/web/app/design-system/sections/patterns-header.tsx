'use client';

import { Archive, Copy, Eye, Pencil, Plus, Send, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';
import { StatusPill } from '../../../components/ds/badge';
import { PageHeader, type PageAction } from '../../../components/ds/page-header';
import { Select, SelectItem } from '../../../components/ds/select';
import { Skeleton } from '../../../components/ds/skeleton';
import { Tab, TabPanel, Tabs, TabsList } from '../../../components/ds/tabs';
import { Specimen } from '../specimen';
import { Example, Phone, Themes, pause } from './patterns-parts';
import styles from './patterns.module.css';

const here = '/design-system/patterns';
const trail = [
  { label: 'Campaigns', href: here },
  { label: 'October product update', href: here },
];
const actions: PageAction[] = [
  { label: 'Preview', icon: <Eye size={16} /> },
  { label: 'Duplicate', icon: <Copy size={16} />, shortcut: '⌘D' },
  { label: 'Archive', icon: <Archive size={16} /> },
  { label: 'Delete', icon: <Trash2 size={16} />, danger: true },
];

function CampaignHeader() {
  return (
    <Tabs defaultValue="overview">
      <PageHeader
        headingLevel={3}
        breadcrumb={trail}
        title="October product update"
        status={<StatusPill tone="sage">Sent</StatusPill>}
        description="Sent to Newsletter on Wed 21 Oct at 10:02. Most people open it within a day."
        actions={actions}
        primary={{ label: 'Send again', icon: <Send size={16} /> }}
        tabs={
          <TabsList label="Campaign">
            <Tab value="overview">Overview</Tab>
            <Tab value="recipients" count={8240}>
              Recipients
            </Tab>
            <Tab value="links" count={6}>
              Links
            </Tab>
            <Tab value="content">Content</Tab>
          </TabsList>
        }
      />
      <TabPanel value="overview" className={styles.tabWords}>
        How the campaign did, in numbers.
      </TabPanel>
      <TabPanel value="recipients" className={styles.tabWords}>
        Everyone it went to, with what they did.
      </TabPanel>
      <TabPanel value="links" className={styles.tabWords}>
        Each link and its clicks.
      </TabPanel>
      <TabPanel value="content" className={styles.tabWords}>
        The email as people saw it.
      </TabPanel>
    </Tabs>
  );
}

function LoadingAction() {
  const [loading, setLoading] = useState(false);
  return (
    <PageHeader
      headingLevel={3}
      title="Webinar invitation"
      status={<StatusPill tone="amber">Scheduled</StatusPill>}
      description="Leaves Mon 09:00. Press Pause to see the button wait."
      primary={{
        label: 'Pause',
        loading,
        onSelect: async () => {
          setLoading(true);
          await pause(1200);
          setLoading(false);
        },
      }}
    />
  );
}

export function HeaderSpecimens() {
  return (
    <>
      <Specimen
        title="Page header"
        description="The top of every page: where you are, what this is, how it stands, and what you can do. One solid button at most; what does not fit moves into More."
        motion="tab underline slides 300ms spring-slide · menu in 150ms ease-panel · out 120ms · nothing moves on load"
        layout="block"
      >
        <Themes stacked>{() => <CampaignHeader />}</Themes>
      </Specimen>
      <Specimen
        title="Page header, its parts"
        description="Every part is optional. A part that has nothing to say takes no room."
        layout="block"
      >
        <div className={styles.parts}>
          <Example label="Title and one action">
            <PageHeader
              headingLevel={3}
              title="Contacts"
              description="Everyone you can write to."
              actions={[{ label: 'Import', icon: <Upload size={16} /> }]}
              primary={{ label: 'Add contact', icon: <Plus size={16} />, shortcut: 'C' }}
            />
          </Example>
          <Example label="With a way back">
            <PageHeader
              headingLevel={3}
              back={{ label: 'Domains', href: here }}
              title="news.northwind.example"
              status={<StatusPill tone="amber">Pending</StatusPill>}
              description="Two DNS records are still missing."
              primary={{ label: 'Check again' }}
            />
          </Example>
          <Example label="With controls that change the whole page">
            <PageHeader
              headingLevel={3}
              title="Monitoring"
              description="Every email sent in the last 24 hours."
              controls={
                <Select aria-label="Period" tone="surface" defaultValue="1">
                  <SelectItem value="1">Last 24 hours</SelectItem>
                  <SelectItem value="7">Last 7 days</SelectItem>
                </Select>
              }
              primary={{ label: 'New alert', icon: <Plus size={16} /> }}
            />
          </Example>
          <Example label="An action that takes a moment">
            <LoadingAction />
          </Example>
          <Example label="While the name loads">
            <PageHeader
              headingLevel={3}
              breadcrumb={[{ label: 'Campaigns', href: here }, { label: 'Loading' }]}
              title={
                <>
                  <span className="visually-hidden">Loading campaign</span>
                  <Skeleton width={236} height={20} className={styles.titleLine} />
                </>
              }
              description={
                <Skeleton shape="text" width="min(100%, 320px)" className={styles.line} />
              }
              primary={{ label: 'Send again', disabled: true }}
            />
          </Example>
          <Example label="A long name and a disabled action">
            <PageHeader
              headingLevel={3}
              breadcrumb={trail.slice(0, 1).concat({
                label: 'Everything that changed for customers of the winter workshop series',
                href: here,
              })}
              title="Everything that changed for customers of the winter workshop series"
              status={<StatusPill>Draft</StatusPill>}
              actions={[{ label: 'Rename', icon: <Pencil size={16} /> }]}
              primary={{ label: 'Schedule', disabled: true }}
            />
          </Example>
        </div>
      </Specimen>
      <Specimen
        title="Page header on a phone"
        description="At 390 the actions go under the title. The main one keeps its place, the others fold into More."
        layout="block"
      >
        <Themes>
          {(theme) => (
            <Phone>
              {theme === 'dark' ? (
                <CampaignHeader />
              ) : (
                <div className={styles.phoneStack}>
                  <PageHeader
                    headingLevel={3}
                    back={{ label: 'Domains', href: here }}
                    title="news.northwind.example"
                    status={<StatusPill tone="amber">Pending</StatusPill>}
                    description="Two DNS records are still missing."
                    actions={[{ label: 'Remove', danger: true }]}
                    primary={{ label: 'Check again' }}
                  />
                  <PageHeader
                    headingLevel={3}
                    title="Contacts"
                    description="Everyone you can write to."
                    actions={[
                      { label: 'Import', icon: <Upload size={16} /> },
                      { label: 'Export', icon: <Copy size={16} /> },
                      { label: 'Clean up', icon: <Trash2 size={16} /> },
                    ]}
                  />
                </div>
              )}
            </Phone>
          )}
        </Themes>
      </Specimen>
    </>
  );
}

'use client';
import { useState } from 'react';
import { api, date, pretty } from '../lib/api';
import type { EmailRequest } from './compose-parts';
import { EventTimeline, TimelineEvent } from './ds/event-timeline';
import { SectionCard } from './ds/page-layout';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import type { Email } from './email-model';
import {
  EmailFrame,
  lockedEmail,
  PlainText,
  ProblemBanner,
  Source,
  Waiting,
} from './sending-parts';
import styles from './sending.module.css';

const attemptTones: Record<string, 'sage' | 'amber' | 'red'> = {
  accepted: 'sage',
  ambiguous: 'amber',
  permanent_failure: 'red',
};

export function RecordedTimeline({ email }: { email: Email }) {
  return (
    <SectionCard title="Timeline" role="region" aria-label="Timeline" data-tour="emails-timeline">
      <EventTimeline className={styles.timeline}>
        <TimelineEvent
          name="Accepted by Flare"
          time={date(email.created_at)}
          dateTime={email.created_at}
        />
        {email.attempts.map((attempt) => (
          <TimelineEvent
            key={attempt.ordinal}
            name={`${attempt.provider} · ${attempt.status.replaceAll('_', ' ')}`}
            tone={attemptTones[attempt.status]}
            detail={attempt.error}
            time={date(attempt.started_at)}
            dateTime={attempt.started_at}
          />
        ))}
        {email.events.map((event, index) => (
          <TimelineEvent
            key={index}
            name={event.type}
            detail={event.recipient}
            time={date(event.created_at)}
            dateTime={event.created_at}
          />
        ))}
      </EventTimeline>
    </SectionCard>
  );
}

export function Content({ id, request }: { id: string; request: EmailRequest }) {
  const [tab, setTab] = useState('preview');
  const [mime, setMime] = useState<{ source?: string; error?: unknown }>();
  const load = async () => {
    setMime(undefined);
    try {
      setMime({ source: (await api<{ source: string }>(`emails/${id}/source`)).source });
    } catch (error) {
      setMime({ error });
    }
  };
  return (
    <SectionCard title="Content" data-tour="emails-content">
      <Tabs
        value={tab}
        onValueChange={(next) => {
          setTab(next);
          if (next === 'raw') void load();
        }}
      >
        <TabsList label="Sent email content">
          <Tab value="preview">Preview</Tab>
          <Tab value="text">Plain text</Tab>
          <Tab value="request">Request</Tab>
          <Tab value="raw">Raw MIME</Tab>
        </TabsList>
        <TabPanel value="preview">
          {request.html ? (
            <EmailFrame title="Email preview" document={lockedEmail(request.html)} />
          ) : (
            <PlainText>{request.text || 'This email has no content to preview.'}</PlainText>
          )}
        </TabPanel>
        <TabPanel value="text">
          <PlainText>{request.text || 'No plain-text part'}</PlainText>
        </TabPanel>
        <TabPanel value="request">
          <Source language="JSON" code={pretty(request)} />
        </TabPanel>
        <TabPanel value="raw">
          {!mime ? (
            <Waiting>Loading the MIME source…</Waiting>
          ) : mime.error ? (
            <ProblemBanner
              title="MIME source could not be loaded"
              error={mime.error}
              onRetry={() => void load()}
            />
          ) : (
            <Source language="MIME" code={mime.source || 'No MIME source available.'} />
          )}
        </TabPanel>
      </Tabs>
    </SectionCard>
  );
}

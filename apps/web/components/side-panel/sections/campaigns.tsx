'use client';
import { useSearchParams } from 'next/navigation';
import type { HomeCampaign } from '../../../lib/campaign-home';
import { Sparkline } from './charts';
import { useDays, useQuiet } from './data';
import { daily, edited, gettingWorse, hourStart, newestFirst, share, when } from './numbers';
import { AddLink, More, QuerySection, Row, Rows } from './parts';
import type { SectionProps } from './types';
import styles from './sections.module.css';

type Campaign = HomeCampaign & { updated_at?: string };

export function CampaignsSection({ id, writable }: SectionProps) {
  const query = useQuiet<Campaign[]>('broadcasts', 30);
  const pick = (status: string) => (query.data ?? []).filter((row) => row.status === status);
  const scheduled = pick('scheduled').toSorted((a, b) =>
    String(a.scheduled_at).localeCompare(String(b.scheduled_at)),
  );
  const drafts = newestFirst(pick('draft'));
  const row = (campaign: Campaign, detail?: string) => (
    <Row
      key={campaign.id}
      href={`/broadcasts/${campaign.id}`}
      selected={campaign.id === id}
      title={campaign.name}
      detail={detail && <span className={styles.mono}>{detail}</span>}
    />
  );
  return (
    <>
      <QuerySection
        query={query}
        label="Scheduled"
        empty="Nothing scheduled"
        isEmpty={() => !scheduled.length}
        action={writable && <AddLink label="Create a campaign" href="/broadcasts?create=1" />}
      >
        {() => (
          <Rows>
            {scheduled
              .slice(0, 3)
              .map((item) => row(item, item.scheduled_at ? when(item.scheduled_at) : 'No date'))}
          </Rows>
        )}
      </QuerySection>
      <QuerySection query={query} label="Drafts" empty="No drafts" isEmpty={() => !drafts.length}>
        {() => <Rows>{drafts.slice(0, 3).map((item) => row(item, edited(item)))}</Rows>}
      </QuerySection>
    </>
  );
}

type Template = { id: string; name: string; updated_at?: string };
export function TemplatesSection({ id }: SectionProps) {
  const query = useQuiet<Template[]>('templates');
  return (
    <QuerySection
      query={query}
      label="Recent"
      empty="No templates yet"
      isEmpty={(rows) => !rows.length}
    >
      {(rows) => (
        <>
          <Rows>
            {newestFirst(rows)
              .slice(0, 4)
              .map((template) => (
                <Row
                  key={template.id}
                  href={`/templates/${template.id}`}
                  selected={template.id === id}
                  leading={<Thumbnail />}
                  title={template.name}
                  detail={<span className={styles.mono}>{edited(template)}</span>}
                />
              ))}
          </Rows>
          {id && <More href="/templates" shown={4} total={rows.length} />}
        </>
      )}
    </QuerySection>
  );
}

const Thumbnail = () => (
  <svg className={styles.thumb} viewBox="0 0 28 36" fill="none" aria-hidden="true">
    <rect
      x="0.5"
      y="0.5"
      width="27"
      height="35"
      rx="4.5"
      fill="var(--color-surface)"
      stroke="currentColor"
    />
    <rect x="5" y="6" width="18" height="9" rx="2" fill="var(--color-selected)" />
    <path
      d="M5 20h18M5 24h12M5 29h6"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);

type Day = {
  sent: number;
  sent_recipients: number;
  bounced: number;
  opened: number;
  clicked: number;
};
type Rates = { open: number | null; click: number | null; bounce: number | null };
export function ResultsSection() {
  const params = useSearchParams();
  const asked = Number(params.get('days'));
  const days = [1, 7, 30, 90].includes(asked) ? asked : 7;
  const from = hourStart(new Date(), days * 24);
  const query = useQuiet<{ totals: Day; rates: Rates; series: Day[] }>(
    `metrics?${new URLSearchParams({ from: from.toISOString() })}`,
  );
  const volume = useDays(from).data;
  const sent = (row: { sent: number }) => row.sent;
  return (
    <QuerySection
      query={query}
      label="Key rates"
      empty="No results in this period"
      isEmpty={({ totals }) => !totals.sent}
      note={() => `${days}d`}
    >
      {({ rates, series }) => (
        <Rows>
          <Rate
            name="Open rate"
            value={rates.open}
            up
            days={daily(series, (row) => row.opened, sent)}
          />
          <Rate
            name="Click rate"
            value={rates.click}
            up
            days={daily(series, (row) => row.clicked, sent)}
          />
          <Rate
            name="Bounce rate"
            value={rates.bounce}
            days={daily(
              series,
              (row) => row.bounced,
              (row) => row.sent_recipients,
            )}
          />
          {volume && volume.totals.sent > 0 && (
            <Rate
              name="Unsubscribe rate"
              value={volume.totals.unsubscribed / volume.totals.sent}
              days={daily(volume.data, (row) => row.unsubscribed, sent)}
            />
          )}
        </Rows>
      )}
    </QuerySection>
  );
}

function Rate({
  name,
  value,
  up = false,
  days,
}: {
  name: string;
  value: number | null;
  up?: boolean;
  days: number[];
}) {
  if (value == null) return null;
  return (
    <Row
      title={name}
      trailing={
        <>
          <Sparkline
            values={days}
            bad={gettingWorse(days, up)}
            summary={`${name} by day: ${days.map((item) => share(item, 1)).join(', ')}`}
          />
          <span className={styles.rate}>{share(value, 1)}</span>
        </>
      }
    />
  );
}

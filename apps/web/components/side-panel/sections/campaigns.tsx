'use client';
import type { ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { nextCampaigns, type CampaignLine, type CampaignPage } from '../../../lib/campaign-root';
import { Clock, PenLine } from 'lucide-react';
import { Sparkline } from '../../ds/chart';
import { useDays, useQuiet } from './data';
import { daily, edited, gettingWorse, hourStart, newestFirst, share, when, whole } from './numbers';
import { AddLink, More, QuerySection, Row, Rows } from './parts';
import type { SectionProps } from './types';
import styles from './sections.module.css';

const newestDrafts = 'platform/broadcasts?status=draft&sort=date&limit=3';

export function CampaignsSection({ id, writable }: SectionProps) {
  const scheduled = useQuiet<CampaignPage>(nextCampaigns(3), 30);
  const drafts = useQuiet<CampaignPage>(newestDrafts, 30);
  const row = (campaign: CampaignLine, icon: ReactNode, detail?: string) => (
    <Row
      key={campaign.id}
      href={`/broadcasts/${campaign.id}`}
      selected={campaign.id === id}
      leading={icon}
      title={campaign.name}
      trailing={campaign.audience.size ? whole(campaign.audience.size) : undefined}
      detail={detail && <span className={styles.mono}>{detail}</span>}
    />
  );
  return (
    <>
      <QuerySection
        query={scheduled}
        label="Scheduled"
        empty="Nothing scheduled"
        isEmpty={({ data }) => !data.length}
        action={writable && <AddLink label="Create a campaign" href="/broadcasts?create=1" />}
      >
        {({ data }) => (
          <Rows>
            {data.map((item) =>
              row(item, <Clock />, item.scheduled_at ? when(item.scheduled_at) : 'No date'),
            )}
          </Rows>
        )}
      </QuerySection>
      <QuerySection
        query={drafts}
        label="Drafts"
        empty="No drafts"
        isEmpty={({ data }) => !data.length}
      >
        {({ data }) => <Rows>{data.map((item) => row(item, <PenLine />, edited(item)))}</Rows>}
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
                  leading={<Thumbnail id={template.id} />}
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

const covers = ['sage', 'amber', undefined];
function Thumbnail({ id }: { id: string }) {
  const cover = covers[[...id].reduce((sum, letter) => sum + letter.codePointAt(0)!, 0) % 3];
  return (
    <span className={styles.thumb} data-cover={cover}>
      <i />
      <b />
      <i />
      <i />
    </span>
  );
}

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
      note={() => (days === 1 ? '24 hours' : `${days} days`)}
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
          {days.length > 1 && (
            <span className={styles.spark}>
              <Sparkline
                values={days}
                height={24}
                area={false}
                color={gettingWorse(days, up) ? 'red' : 'sage'}
                label={`${name} by day: ${days.map((item) => share(item, 1)).join(', ')}`}
              />
            </span>
          )}
          <span className={styles.rate}>{share(value, 1)}</span>
        </>
      }
    />
  );
}

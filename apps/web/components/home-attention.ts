import type { HomeDomain } from '../lib/campaign-home';
import { campaignStatus } from '../lib/campaign-report';
import { waitingText, type CampaignLine } from '../lib/campaign-root';
import { momentText } from './campaign-model';
import { goesOut } from './home-summary';
import { dayStart, plural, upTo } from './side-panel/sections/numbers';

type Found = { data: unknown[]; has_more?: boolean };
export type Needs = {
  campaigns: CampaignLine[];
  domains?: HomeDomain[];
  alerts?: { data: { message: string }[]; has_more?: boolean };
  delivery?: {
    status: 'healthy' | 'watch' | 'act';
    domains?: { domain_name: string; status: string; next_steps: string[] }[];
  };
  unread?: number;
  failures?: Found;
};
export type Need = {
  id: string;
  icon: 'campaign' | 'domain' | 'alert' | 'delivery' | 'inbox' | 'failure';
  urgent: boolean;
  title: string;
  detail: string;
  href: string;
};

const day = 86_400_000;

function campaignNeed(campaign: CampaignLine, now: Date): Need | undefined {
  const { id, name, status, waiting, scheduled_at, started_at } = campaign;
  const need = { id, icon: 'campaign' as const, href: `/broadcasts/${id}` };
  if (waiting) {
    const { title, next } = waitingText(waiting, momentText, now.getTime());
    const [, reason = title] = title.split(': ');
    return {
      ...need,
      urgent: true,
      title: `${name} is waiting`,
      detail: `${reason.charAt(0).toUpperCase()}${reason.slice(1)}. ${next}`.trim(),
    };
  }
  if (campaignStatus(campaign).label === 'Failed')
    return started_at && Date.parse(started_at) >= dayStart(now, 6).getTime()
      ? {
          ...need,
          urgent: true,
          title: `${name} did not go out`,
          detail: 'Open it to see why and who missed it.',
        }
      : undefined;
  if (status !== 'scheduled' || !scheduled_at) return undefined;
  const left = Date.parse(scheduled_at) - now.getTime();
  if (left > day) return undefined;
  const to = campaign.audience_id ? (campaign.audience.segment?.name ?? 'a list') : 'all contacts';
  return {
    ...need,
    urgent: false,
    title: name,
    detail: `${goesOut(scheduled_at, now)}, to ${to}. You can still change it.`,
  };
}

export function attention(
  { campaigns, domains = [], alerts, delivery, unread = 0, failures }: Needs,
  now: Date,
): Need[] {
  const needs: Need[] = campaigns.flatMap((campaign) => campaignNeed(campaign, now) ?? []);
  for (const { id, name, status } of domains)
    if (status === 'failed')
      needs.push({
        id,
        icon: 'domain',
        urgent: true,
        title: `${name} failed its DNS check`,
        detail: 'Emails from it cannot go out until its records are right.',
        href: `/domains/${id}`,
      });
  const open = alerts?.data ?? [];
  if (open.length)
    needs.push({
      id: 'alerts',
      icon: 'alert',
      urgent: true,
      title:
        open.length === 1
          ? 'One alert is open'
          : `${upTo(open.length, Boolean(alerts!.has_more))} alerts are open`,
      detail: open[0]!.message,
      href: '/alerts',
    });
  else if (delivery && delivery.status !== 'healthy') {
    const bad = delivery.domains?.find(({ status }) => status === delivery.status);
    const unverified = domains.find(
      ({ name, status }) => name === bad?.domain_name && status !== 'verified',
    );
    if (unverified) {
      if (unverified.status !== 'failed')
        needs.push({
          id: unverified.id,
          icon: 'domain',
          urgent: false,
          title: `${unverified.name} is not verified yet`,
          detail: 'Add its DNS records to finish setting it up.',
          href: `/domains/${unverified.id}`,
        });
    } else
      needs.push({
        id: 'delivery',
        icon: 'delivery',
        urgent: delivery.status === 'act',
        title: `${delivery.status === 'act' ? 'Delivery needs action' : 'Keep an eye on delivery'}${bad ? ` from ${bad.domain_name}` : ''}`,
        detail: bad?.next_steps[0] ?? 'More bounces or spam reports than usual in the last day.',
        href: '/monitoring',
      });
  }
  if (unread)
    needs.push({
      id: 'inboxes',
      icon: 'inbox',
      urgent: false,
      title: plural(unread, 'unread conversation'),
      detail: 'Nobody on your team has read them yet.',
      href: '/inboxes',
    });
  const failed = failures?.data.length ?? 0;
  if (failed)
    needs.push({
      id: 'dead-letters',
      icon: 'failure',
      urgent: false,
      title: `${upTo(failed, Boolean(failures!.has_more))} ${failed === 1 ? 'job' : 'jobs'} gave up`,
      detail: 'Emails, webhooks or runs that failed every try. Run them again, or let them go.',
      href: '/dead-letters',
    });
  return needs.toSorted((a, b) => Number(b.urgent) - Number(a.urgent));
}

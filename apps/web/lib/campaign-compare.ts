import type { CampaignLine } from './campaign-root';

export const mostCompared = 6;
export const sentCampaigns =
  'platform/broadcasts?status=queued,waiting,sent&sort=date&limit=100&include=results';

export const readCompared = (value: string | null) =>
  [...new Set((value ?? '').split(',').filter(Boolean))].slice(0, mostCompared);
export const compareHref = (ids: string[]) =>
  `/broadcasts?compare=${ids.slice(0, mostCompared).map(encodeURIComponent).join(',')}`;
export const canCompare = ({ status }: Pick<CampaignLine, 'status'>) =>
  ['queued', 'waiting', 'sent'].includes(status);

export const comparedRates = [
  { rate: 'delivery_rate', count: 'delivered', header: 'Delivered', goodWhen: 'up' },
  { rate: 'open_rate', count: 'opened', header: 'Opened', goodWhen: 'up' },
  { rate: 'click_rate', count: 'clicked', header: 'Clicked', goodWhen: 'up' },
  { rate: 'bounce_rate', count: 'bounced', header: 'Bounced', goodWhen: 'down' },
  { rate: 'unsubscribe_rate', count: 'unsubscribed', header: 'Unsubscribed', goodWhen: 'down' },
] as const;
export type ComparedRate = (typeof comparedRates)[number];

export function bestOf(rows: CampaignLine[], { rate, goodWhen }: ComparedRate) {
  const known = rows.flatMap(({ id, results }) => {
    const value = results?.[rate];
    return value == null || !results?.sent ? [] : [{ id, value }];
  });
  if (known.length < 2) return undefined;
  const pick = goodWhen === 'up' ? Math.max : Math.min;
  const best = pick(...known.map(({ value }) => value));
  const winners = known.filter(({ value }) => value === best);
  return winners.length === 1 ? winners[0]!.id : undefined;
}

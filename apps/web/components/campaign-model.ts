import { useQueryClient } from '@tanstack/react-query';
import { useApi } from '../lib/api';
import {
  campaignStatus,
  readAbTest,
  type AbDraft,
  type BasicStats,
  type Counts,
  type Progress,
  type SavedAbTest,
} from '../lib/campaign-report';
import type { Tone } from './ds/badge';
import type { Utm } from '../lib/campaign-links';
import type { FollowUpWhen } from '../lib/campaign-root';
import type { SavedDesign } from './email-builder/design';

export type Named = { id: string; name: string };
export type Template = Named & { current_version: number; identifier: string };
export type Content = {
  subject: string;
  html: string;
  text_body?: string | null;
  variables: Record<string, unknown>;
  design?: SavedDesign | null;
};
export type Campaign = Partial<SavedAbTest> & {
  id: string;
  name: string;
  sender: string;
  template_id: string;
  template_version: number;
  list_id?: string | null;
  segment_id: string | null;
  topic_id: string | null;
  rate_per_second: number;
  created_at?: string;
  updated_at?: string;
  status: string;
  scheduled_at: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  decide_at?: string | null;
  winner?: number | null;
  error: string | null;
  design?: SavedDesign | null;
  results?: Counts | null;
  utm?: Utm | null;
  follow_up?: { broadcast_id: string; when: FollowUpWhen } | null;
  stats: BasicStats;
};
export type Timing = 'draft' | 'now' | 'later';
export type Delivery = { timing: Timing; at?: string };
export type CampaignDraft = {
  name: string;
  sender: string;
  audience: 'all' | 'list' | 'segment';
  list_id: string;
  segment_id: string;
  topic_id: string;
  rate_per_second: number;
  mode: 'template' | 'compose';
  composed: boolean;
  template_id: string;
  template_version: number;
  subject: string;
  html: string;
  text: string;
  variables: Record<string, unknown>;
  design: SavedDesign | null;
  timing: Timing;
  day: string;
  time: string;
  ab?: AbDraft;
  utm?: Utm;
  updated_at?: string;
  request?: { body: string; key: string };
};

export type Beginning = {
  list_id?: string;
  segment_id?: string;
  topic_id?: string;
  template_id?: string;
  template_version?: number;
};

export function initialDraft(
  production: boolean,
  campaign?: Campaign,
  begin: Beginning = {},
  content?: Content,
): CampaignDraft {
  const ab = campaign && readAbTest(campaign, content?.variables);
  const from = campaign ?? begin;
  const written = Boolean(content) || (!campaign && !production && !begin.template_id);
  return {
    name: campaign?.name ?? '',
    sender: campaign?.sender ?? '',
    audience: from.list_id ? 'list' : from.segment_id ? 'segment' : 'all',
    list_id: from.list_id ?? '',
    segment_id: from.segment_id ?? '',
    topic_id: from.topic_id ?? '',
    rate_per_second: campaign?.rate_per_second ?? 10,
    mode: written ? 'compose' : 'template',
    composed: written,
    template_id: from.template_id ?? '',
    template_version: from.template_version ?? 1,
    subject: content?.subject ?? '',
    html: content?.html ?? '',
    text: content?.text_body ?? '',
    variables: content?.variables ?? {},
    design: (content && campaign?.design) || null,
    timing: 'draft',
    day: '',
    time: '',
    ...(ab ? { ab } : {}),
    ...(campaign?.utm ? { utm: campaign.utm } : {}),
  };
}

const tones: Record<string, Tone> = {
  Scheduled: 'blue',
  Sending: 'sage',
  Sent: 'sage',
  Waiting: 'amber',
  Failed: 'red',
};
export function statusOf(campaign: Progress) {
  const { label } = campaignStatus(campaign);
  return { label, tone: tones[label] ?? ('neutral' as const), live: label === 'Sending' };
}

const clock = (at: Date) =>
  at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
const dayOf = (at: Date, now: Date) =>
  at.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
const near: Record<string, string> = { '-1': 'yesterday', 0: 'today', 1: 'tomorrow' };

export function momentText(value: string, now = new Date()) {
  const at = new Date(value);
  const days = Math.round((midnight(at) - midnight(now)) / 86_400_000);
  return `${near[days] ?? `on ${dayOf(at, now)}`} at ${clock(at)}`;
}
export function shortMoment(value: string, now = new Date()) {
  const at = new Date(value);
  return `${dayOf(at, now)}, ${clock(at)}`;
}

export const people = (count: number) =>
  `${count.toLocaleString()} ${count === 1 ? 'person' : 'people'}`;

export function useAudienceNames() {
  const lists = useApi<Named[]>('contact-lists');
  const segments = useApi<Named[]>('audience-segments');
  return ({ list_id, segment_id }: Pick<Campaign, 'list_id' | 'segment_id'>) => {
    if (!list_id && !segment_id) return 'All contacts';
    const query = list_id ? lists : segments;
    if (query.isPending) return undefined;
    return (
      query.data?.find(({ id }) => id === (list_id ?? segment_id))?.name ??
      (list_id ? 'A contact list' : 'A segment')
    );
  };
}

export function useCampaignReload() {
  const client = useQueryClient();
  return () =>
    client.invalidateQueries({
      predicate: ({ queryKey }) => /^(platform\/)?broadcasts\b/.test(String(queryKey[1])),
    });
}

export function savedAddress(id: string, { timing, at }: Delivery) {
  const query = new URLSearchParams({
    ...(timing === 'draft' ? {} : { send: timing }),
    ...(at ? { at } : {}),
  }).toString();
  return `/broadcasts/${id}${query && `?${query}`}`;
}

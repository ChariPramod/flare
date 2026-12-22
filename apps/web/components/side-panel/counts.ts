'use client';
import { usePathname } from 'next/navigation';
import { useApi, type Session } from '../../lib/api';
import type { ContactSummary, HomeDomain } from '../../lib/campaign-home';
import type { CampaignPage } from '../../lib/campaign-root';
import type { NavCount } from '../ds/nav-row';
import type { WorkspaceView } from '../navigation';
import {
  health,
  inboxSeen,
  useDeliveryHealth,
  useLastDay,
  useQuiet,
  useSuppressions,
  useTestInbox,
  type ApiKey,
  type AutomationRow,
  type Listed,
  type Webhook,
} from './sections/data';
import { plural, sentToday, upTo } from './sections/numbers';

export function countOf(
  value: number | undefined,
  one: string,
  options: {
    many?: string;
    more?: boolean;
    variant?: NavCount['variant'];
    dot?: NavCount['dot'];
  } = {},
): NavCount | undefined {
  if (!value) return undefined;
  const { many = `${one}s`, more = false, variant, dot } = options;
  return {
    value,
    label: more ? `${upTo(value, true)} ${many}` : plural(value, one, many),
    ...(more ? { more } : {}),
    ...(variant ? { variant } : {}),
    ...(dot ? { dot } : {}),
  };
}

export function domainDot(domains: { status: string }[] = []): NavCount['dot'] {
  if (domains.some((domain) => domain.status === 'failed')) return 'red';
  return domains.every((domain) => domain.status === 'verified') ? 'sage' : 'amber';
}

const page = 100;

export function useNavCounts(view: WorkspaceView): Partial<Record<string, NavCount>> {
  const session = useApi<Session>('session').data;
  const inInbox = usePathname().startsWith('/test-inbox');
  const developer = view === 'developer';
  const writable = session?.principal.role !== 'viewer';
  const campaigns = useQuiet<CampaignPage>('platform/broadcasts?limit=1&include=statuses').data;
  const contacts = useQuiet<ContactSummary>('contacts/summary').data;
  const templates = useQuiet<unknown[]>('templates').data?.length;
  const automations = useQuiet<AutomationRow[]>('automations').data;
  const domains = useQuiet<HomeDomain[]>('domains').data;
  const hours = useLastDay().data;
  const suppressions = useSuppressions().data;
  const inbox = useTestInbox().data;
  const teams = useQuiet<{ unread_total: number }>(
    'platform/inboxes?limit=1&include=unread_total',
    30,
  ).data;
  const keys = useQuiet<ApiKey[]>(developer && writable ? 'api-keys' : undefined).data;
  const webhooks = useQuiet<Webhook[]>(developer ? 'webhooks' : undefined).data;
  const alerts = useQuiet<Listed<unknown>>(
    developer ? 'platform/alerts?status=open&limit=50' : undefined,
  ).data;
  const failures = useQuiet<Listed<unknown>>(developer ? 'dead-letters?page=1&limit=25' : undefined)
    .data?.data.length;
  const requests = useQuiet<{ total: number }>(
    developer ? 'logs/summary?source=key' : undefined,
  ).data;
  const delivery = useDeliveryHealth(developer).data;
  const verdict = delivery && health[delivery.status];
  const seen = session ? inboxSeen(session.principal.environmentId) : '';
  const fresh = inInbox ? 0 : (inbox?.data.filter((email) => email.created_at > seen).length ?? 0);
  const counts = {
    broadcasts: countOf(campaigns?.statuses?.scheduled, 'scheduled campaign', { variant: 'soft' }),
    audience: countOf(contacts?.subscribed, 'contact'),
    templates: countOf(templates, 'template', { more: templates === page }),
    automations: countOf(
      automations?.filter((automation) => automation.enabled).length,
      'active automation',
    ),
    domains: countOf(domains?.length, 'domain', { dot: domainDot(domains) }),
    emails: countOf(hours && sentToday(hours.data, new Date()), 'email sent today', {
      many: 'emails sent today',
    }),
    suppressions: countOf(suppressions?.total, 'blocked address', { many: 'blocked addresses' }),
    'test-inbox': fresh
      ? countOf(fresh, 'new test email', { more: fresh === 25, variant: 'attention' })
      : countOf(inbox?.data.length, 'test email', { more: inbox?.has_more }),
    inboxes: countOf(teams?.unread_total, 'unread conversation', { variant: 'attention' }),
    'api-keys': countOf(keys?.filter((key) => !key.revoked_at).length, 'API key'),
    webhooks: countOf(webhooks?.length, 'webhook'),
    alerts: countOf(alerts?.data.length, 'open alert', {
      more: alerts?.has_more,
      variant: 'attention',
    }),
    logs: countOf(requests?.total, 'request from your code in 24 hours', {
      many: 'requests from your code in 24 hours',
    }),
    monitoring: verdict && { label: `Delivery: ${verdict[1]}`, dot: verdict[0] },
    'dead-letters': countOf(failures, 'dead letter', { more: failures === 25, variant: 'soft' }),
  };
  return Object.fromEntries(Object.entries(counts).filter(([, count]) => count));
}

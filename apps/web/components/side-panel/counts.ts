'use client';
import { usePathname } from 'next/navigation';
import { useApi, type Session } from '../../lib/api';
import type { ContactSummary, HomeCampaign, HomeDomain } from '../../lib/campaign-home';
import { savedView } from '../navigation';
import {
  inboxSeen,
  useLastDay,
  useQuiet,
  useSuppressions,
  useTestInbox,
  type ApiKey,
  type AutomationRow,
  type Listed,
  type Webhook,
} from './sections/data';
import { plural, sentToday, upTo, whole } from './sections/numbers';

export type NavCount = {
  text: string;
  label: string;
  style?: 'plain' | 'soft' | 'attention';
  dot?: 'sage' | 'amber' | 'red';
};

export function countOf(
  value: number | undefined,
  one: string,
  options: { many?: string; more?: boolean; style?: NavCount['style']; dot?: NavCount['dot'] } = {},
): NavCount | undefined {
  if (!value) return undefined;
  const { many = `${one}s`, more = false, style = 'plain', dot } = options;
  return {
    text: more ? upTo(value, true) : whole(value),
    label: more ? `${upTo(value, true)} ${many}` : plural(value, one, many),
    style,
    ...(dot ? { dot } : {}),
  };
}

export function domainDot(domains: { status: string }[] = []): NavCount['dot'] {
  if (domains.some((domain) => domain.status === 'failed')) return 'red';
  return domains.every((domain) => domain.status === 'verified') ? 'sage' : 'amber';
}

const page = 100;

export function useNavCounts(): Partial<Record<string, NavCount>> {
  const session = useApi<Session>('session').data;
  const inInbox = usePathname().startsWith('/test-inbox');
  const developer = session ? savedView(session.user.id) === 'developer' : false;
  const writable = session?.principal.role !== 'viewer';
  const campaigns = useQuiet<HomeCampaign[]>('broadcasts').data;
  const contacts = useQuiet<ContactSummary>('contacts/summary').data;
  const templates = useQuiet<unknown[]>('templates').data?.length;
  const automations = useQuiet<AutomationRow[]>('automations').data;
  const domains = useQuiet<HomeDomain[]>('domains').data;
  const hours = useLastDay().data;
  const suppressions = useSuppressions().data;
  const inbox = useTestInbox().data;
  const keys = useQuiet<ApiKey[]>(developer && writable ? 'api-keys' : undefined).data;
  const webhooks = useQuiet<Webhook[]>(developer ? 'webhooks' : undefined).data;
  const alerts = useQuiet<Listed<unknown>>(
    developer ? 'platform/alerts?status=open&limit=50' : undefined,
  ).data;
  const failures = useQuiet<Listed<unknown>>(developer ? 'dead-letters?page=1&limit=25' : undefined)
    .data?.data.length;
  const seen = session ? inboxSeen(session.principal.environmentId) : '';
  const fresh = inInbox ? 0 : (inbox?.data.filter((email) => email.created_at > seen).length ?? 0);
  const counts = {
    broadcasts: countOf(
      campaigns?.filter((campaign) => campaign.status === 'scheduled').length,
      'scheduled campaign',
      { style: 'soft' },
    ),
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
      ? countOf(fresh, 'new test email', { more: fresh === 25, style: 'attention' })
      : countOf(inbox?.data.length, 'test email', { more: inbox?.has_more, style: 'soft' }),
    'api-keys': countOf(keys?.filter((key) => !key.revoked_at).length, 'API key'),
    webhooks: countOf(webhooks?.length, 'webhook'),
    alerts: countOf(alerts?.data.length, 'open alert', {
      more: alerts?.has_more,
      style: 'attention',
    }),
    'dead-letters': countOf(failures, 'dead letter', { more: failures === 25, style: 'soft' }),
  };
  return Object.fromEntries(Object.entries(counts).filter(([, count]) => count));
}

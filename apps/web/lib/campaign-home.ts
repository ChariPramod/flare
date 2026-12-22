import { percent, type Counts } from './campaign-report';

export type SendingPolicy = {
  state: 'pending_review' | 'approved' | 'suspended';
  marketing_enabled: boolean;
  suspension_reason?: string | null;
  daily_limit: number;
  usage: { reserved: number; sent_24h: number };
};
export type HomeDomain = { id: string; name: string; status: string; sending: boolean };
export type HomeCampaign = {
  id: string;
  name: string;
  status: string;
  scheduled_at: string | null;
  created_at: string;
  error?: string | null;
  results?: Counts | null;
};
export type ContactSummary = {
  total: number;
  subscribed: number;
  unsubscribed: number;
  blocked: number;
  added_30d: number;
  unsubscribed_30d: number;
};
const started = new Set(['sending', 'sent']);
export const wasSent = (campaign: HomeCampaign) => started.has(campaign.status);
const verified = (domain: HomeDomain) => domain.sending && domain.status === 'verified';
const canCampaign = (policy: SendingPolicy) =>
  policy.state === 'approved' && policy.marketing_enabled;

export function suspensionReason(reason?: string | null) {
  if (reason === 'complaint_threshold') return 'Too many recipients reported mail as spam.';
  if (reason === 'hard_bounce_threshold') return 'Too much mail went to addresses that bounce.';
  return reason;
}

export function sendingState(policy: SendingPolicy, domains: HomeDomain[]) {
  const left = Math.max(0, policy.daily_limit - policy.usage.reserved - policy.usage.sent_24h);
  if (policy.state === 'suspended')
    return {
      tone: 'failed',
      label: 'Paused',
      text: 'The platform team paused sending for your workspace. Contact them to resume.',
      reason: suspensionReason(policy.suspension_reason),
    };
  if (!canCampaign(policy))
    return {
      tone: 'pending',
      label: 'Waiting for approval',
      text: 'Campaigns can be prepared now and sent once the platform team approves your workspace.',
    };
  if (!domains.some(verified))
    return {
      tone: 'pending',
      label: 'Domain needed',
      text: 'Your workspace is approved. Verify a sending domain to start sending.',
    };
  if (!left)
    return {
      tone: 'pending',
      label: 'Daily limit reached',
      text: `You used all ${policy.daily_limit.toLocaleString()} emails for the last 24 hours. Sending continues as the limit frees up.`,
    };
  return {
    tone: 'active',
    label: 'Ready to send',
    text: `${left.toLocaleString()} of ${policy.daily_limit.toLocaleString()} daily emails left.`,
  };
}

export function campaignResults({ results }: HomeCampaign) {
  if (!results) return 'Open it to see its results';
  const sent = `${results.sent.toLocaleString()} sent`;
  if (!results.sent) return sent;
  return `${sent} · ${percent(results.opened, results.delivered)} opened · ${percent(results.clicked, results.delivered)} clicked`;
}

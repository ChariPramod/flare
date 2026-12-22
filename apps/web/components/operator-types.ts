import type { Tone } from './ds/badge';

export type SendingState = 'pending_review' | 'approved' | 'suspended';
export type OrganizationSummary = {
  id: string;
  name: string;
  slug: string;
  created_at: string;
  state: SendingState;
  suspension_reason: string | null;
  daily_limit: number;
  per_minute_limit: number;
  transactional_approved: boolean;
  marketing_approved: boolean;
  recipients_24h: number | null;
  recipients_30d: number | null;
  bounced_30d: number | null;
  complained_30d: number | null;
  bounce_rate: number | null;
  complaint_rate: number | null;
  verified_domains: number;
  members: number;
};
export type OrganizationList = { has_more: boolean; total: number; data: OrganizationSummary[] };
export type OrganizationKey = {
  id: string;
  name: string;
  prefix: string;
  environment: string;
  permission: string;
  domain: string | null;
  traffic_class: 'transactional' | 'marketing' | null;
  critical_sending: boolean;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
};
export type OrganizationDomain = {
  id: string;
  name: string;
  status: string;
  sending: boolean;
  receiving: boolean;
  checked_at: string | null;
  environment: string;
};
export type OrganizationDetail = OrganizationSummary & {
  member_list: {
    id: string;
    name: string;
    email: string;
    role: string;
    mfa_enabled: boolean;
    created_at: string;
  }[];
  invites: { id: string; email: string; role: string; expires_at: string; expired: boolean }[];
  environments: { id: string; name: string; delivery_mode: string; redirect_to: string | null }[];
  domains: OrganizationDomain[];
  campaigns: {
    id: string;
    name: string;
    status: string;
    environment: string;
    started_at: string | null;
    created_at: string;
    recipients: number | null;
    sent: number | null;
    delivered: number | null;
    opened: number | null;
    bounced: number | null;
    complained: number | null;
  }[];
  failures:
    | {
        id: string;
        subject: string | null;
        status: string;
        updated_at: string;
        environment: string;
        error: string | null;
      }[]
    | null;
};
export type OwnerInvite = {
  email: string;
  expires_at: string;
  accept_url: string;
  email_sent: boolean;
};
export type MailRoute = {
  id: string;
  revision: number;
  name: string;
  traffic_class: 'transactional' | 'marketing';
  trust_tier: 'customer' | 'pareto';
  critical: boolean;
  transport_instances: string[];
  physical_ips: string[];
  proof_reference: string | null;
  verified_at: string | null;
  disabled_at: string | null;
  created_at: string;
};
export type RouteUsers = {
  total: number;
  data: {
    id: string;
    name: string;
    state: SendingState;
    purposes: ('transactional' | 'marketing' | 'critical')[];
    waiting_emails: number;
  }[];
};
export const stateLabels: Record<SendingState, string> = {
  pending_review: 'Not approved',
  approved: 'Approved',
  suspended: 'Suspended',
};
export const stateTones: Record<SendingState, Tone> = {
  pending_review: 'neutral',
  approved: 'sage',
  suspended: 'red',
};
export const percent = (value: number | null) =>
  value === null
    ? 'Not available'
    : value.toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 2 });
export const count = (value: number | null) =>
  value === null ? 'Not available' : value.toLocaleString();
export const rateLimits = { bounce: 0.04, complaint: 0.0008 };

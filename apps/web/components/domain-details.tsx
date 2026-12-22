'use client';
import { StatusPill, type Tone } from './ds/badge';
import type { DnsRecord } from '../lib/dns-records';
import { words } from './sending-parts';

export type Domain = {
  id: string;
  name: string;
  region: string;
  status: string;
  ownership_status?: string;
  readiness?: {
    environment: string;
    blockers?: string[];
    transports?: {
      transport_instance: string;
      provider: string;
      ready: boolean;
      blockers: string[];
      dkim_aligned: boolean | null;
      spf_aligned: boolean | null;
    }[];
  };
  sending: boolean;
  receiving: boolean;
  open_tracking: boolean;
  click_tracking: boolean;
  tracking_subdomain: string;
  enforce_tls: boolean;
  created_at: string;
  checked_at: string | null;
  records: {
    type: string;
    name: string;
    value: string;
    purpose: string;
    status: string;
    required: boolean;
  }[];
};

export type DomainDetails = {
  id: string;
  name: string;
  status: string;
  checked_at: string | null;
  records: DnsRecord[];
  dmarc?: DnsRecord | null;
  dkim_rotation?: { selector: string; current_selector: string };
};
const domainTones: Record<string, Tone> = {
  verified: 'sage',
  pending: 'amber',
  partially_verified: 'amber',
  temporary_failure: 'amber',
  partially_failed: 'red',
  failed: 'red',
};
export function DomainStatus({ status }: { status: string }) {
  return <StatusPill tone={domainTones[status] ?? 'neutral'}>{words(status)}</StatusPill>;
}

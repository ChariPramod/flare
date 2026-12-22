import type { Tone } from './ds/badge';

export type InboundRow = {
  id: string;
  domain_id: string;
  mail_from: string;
  rcpt_to: string;
  subject: string;
  status: string;
  size: number;
  error: string | null;
  created_at: string;
  headers: unknown;
  attachments: { id: string; filename: string; size: number }[];
  attempts: unknown[];
  forwards: {
    id: string;
    rule_id: string;
    status: string;
    message_id: string | null;
    error: string | null;
  }[];
};

export const inboundTones: Record<string, Tone> = { parsed: 'sage', failed: 'red' };

const inboundWords: Record<string, string> = {
  pending: 'Being read',
  parsed: 'Received',
  failed: 'Unreadable',
};
export const inboundLabel = (status: string) => inboundWords[status] ?? status;

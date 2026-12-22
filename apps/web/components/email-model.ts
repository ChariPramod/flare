import type { EmailRequest } from './compose-parts';

export type Email = {
  id: string;
  domain_id?: string | null;
  status: string;
  scheduled_at: string;
  created_at: string;
  request: EmailRequest;
  recipients: { address: string; kind: string; status: string }[];
  events: { type: string; recipient: string; created_at: string }[];
  attempts: {
    provider: string;
    ordinal: number;
    status: string;
    error?: string;
    started_at: string;
  }[];
  error?: string;
  delivery_started_at?: string;
  hold_reason?: string | null;
  next_attempt_at?: string | null;
  traffic_class?: 'transactional' | 'marketing' | null;
  route_snapshot?: { id: string; revision: number } | null;
};

export type EmailExtras = {
  broadcast_id?: string | null;
  size_bytes?: number | null;
  sandbox?: boolean;
  recipients: {
    address: string;
    kind: string;
    open_count: number;
    click_count: number;
    error: string | null;
  }[];
  attachments: {
    id: string;
    filename: string | null;
    size: number;
    content_type: string;
    download_url: string;
  }[];
};

const isEmpty = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === '' ||
  (typeof value === 'object' && !Object.keys(value).length);

export function repeatBody(request: EmailRequest, trafficClass?: string | null) {
  const { attachments, ...rest } = request;
  const body = Object.fromEntries(
    Object.entries({ ...rest, traffic_class: trafficClass }).filter(([, value]) => !isEmpty(value)),
  );
  return attachments.length
    ? {
        ...body,
        attachments: attachments.map(({ filename, content_type }) => ({
          filename,
          content_type,
          content: 'BASE64_OF_THE_FILE',
        })),
      }
    : body;
}

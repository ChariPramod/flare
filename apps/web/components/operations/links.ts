import { hrefOf } from '../../lib/connections';
import type { DayRange } from './address';

export type EmailFilter = Partial<
  Record<
    | 'status'
    | 'reached'
    | 'domain_id'
    | 'template_id'
    | 'broadcast_id'
    | 'api_key_id'
    | 'tag'
    | 'provider',
    string
  >
>;

export const notDelivered = 'bounced,suppressed,failed';

export const emailsHref = (filter: EmailFilter, range?: DayRange) =>
  hrefOf('email', { filter: { ...filter, ...(range && { from: range.start, to: range.end }) } });

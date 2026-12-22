import { useApi } from '../lib/api';
import type { ReceivingRule, ReceivingWebhook } from '../lib/receiving';

export const rulesPath = 'platform/emails/receiving/rules';
export type Listed<Row> = { data: Row[] };
export const useRules = () => useApi<Listed<ReceivingRule>>(rulesPath);
export const useWebhooks = () => useApi<Listed<ReceivingWebhook>>('platform/webhooks?limit=100');

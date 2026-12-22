import type { Tone } from '../ds/badge';

export type Trigger = {
  id: string;
  workflow_id: string;
  transaction_id: string;
  parent_transaction_id?: string | null;
  status: string;
  attempts: number;
  error: string | null;
  cancellation_status?: 'none' | 'pending' | 'confirmed' | 'failed';
  created_at: string;
  updated_at: string;
};

const states: Record<string, { label: string; tone: Tone }> = {
  queued: { label: 'Queued', tone: 'blue' },
  dispatching: { label: 'Starting', tone: 'blue' },
  accepted: { label: 'Accepted', tone: 'sage' },
  failed: { label: 'Failed', tone: 'red' },
  ambiguous: { label: 'Uncertain', tone: 'amber' },
  canceled: { label: 'Cancelled', tone: 'neutral' },
};
export const triggerStates = Object.keys(states);
export const triggerState = (status: string) =>
  states[status] ?? { label: status.replaceAll('_', ' '), tone: 'neutral' as const };

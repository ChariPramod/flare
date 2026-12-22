import type { ApiKey } from './settings-key-parts';

export type KeyUse = { requests?: number; sends?: number };
export type Advice = { id: 'unused' | 'old' | 'wide'; label: string; text: string };

const day = 24 * 60 * 60 * 1000;
const quietDays = 60;
const newDays = 14;
const oldDays = 365;

const ago = (at: string, now: Date) => Math.floor((now.getTime() - Date.parse(at)) / day);

export function keyAdvice(key: ApiKey, now: Date, use?: KeyUse): Advice[] {
  if (key.status !== 'active') return [];
  const found: Advice[] = [];
  const age = ago(key.created_at, now);
  const quiet = key.last_used_at ? ago(key.last_used_at, now) : null;
  if (quiet === null ? age >= newDays : quiet >= quietDays)
    found.push({
      id: 'unused',
      label: 'Unused',
      text:
        quiet === null
          ? `Nobody has used it in the ${age} days since it was created. Revoke it if no application needs it.`
          : `Nobody has used it for ${quiet} days. Revoke it if no application needs it.`,
    });
  if (age >= oldDays)
    found.push({
      id: 'old',
      label: 'Old',
      text: `It is ${age} days old. Rotate it: you get a new key, and the old one keeps working while you replace it.`,
    });
  if (key.permission === 'full_access' && use?.sends !== undefined && Number(use.requests) > 0) {
    if (use.sends === use.requests)
      found.push({
        id: 'wide',
        label: 'Too much access',
        text: 'It may read and change everything, and it only sends email. A key with “Sending only” does the same job, and does less harm if it leaks.',
      });
  } else if (key.permission === 'full_access' && key.can_manage_keys && !key.allowed_ips.length)
    found.push({
      id: 'wide',
      label: 'Too much access',
      text: 'It may change everything and make new keys, from any address. Say which addresses it may be used from.',
    });
  return found;
}

export type Integration = {
  id: string;
  identifier: string;
  name: string;
  provider: string;
  channel: string;
  active: boolean;
  is_primary: boolean;
  priority: number;
  conditions: unknown;
  credentials: string[] | null;
  created_at: string;
  last_used_at?: string | null;
  last_error?: string | null;
  last_run_id?: string | null;
  last_workflow_id?: string | null;
  sent_30d?: number;
  failed_30d?: number;
};
export type Provider = { id: string; name: string; credentials?: string[]; optional?: string[] };
export type Catalog = { channels: Record<string, Provider[]> };
export type Credential = {
  name: string;
  label: string;
  kind: 'text' | 'secret' | 'file' | 'switch';
  optional?: boolean;
  help?: string;
  placeholder?: string;
};

export const channelOrder = ['in_app', 'email', 'sms', 'push', 'chat'];
export const canLead = (channel: string) => channel === 'email' || channel === 'sms';

const needs: Record<string, string> = {
  smtp: 'Sends workflow email through Flare itself. It needs one address on a domain you verified.',
  flare: 'Keeps the messages for the inbox in your product. It needs no setup.',
  twilio: 'Sends text messages. It needs your Twilio account SID, auth token and a sender number.',
  plivo: 'Sends text messages. It needs your Plivo auth ID, auth token and a sender number.',
  apns: 'Sends push messages to Apple devices. It needs a signing key from your Apple developer account.',
  slack: 'Posts to Slack. It needs an incoming webhook address, here or in each person’s data.',
  discord: 'Posts to Discord. It needs a channel webhook address, here or in each person’s data.',
};
export const needsOf = ({ id, name, credentials = [] }: Provider) =>
  needs[id] ?? (credentials.length ? `${name} needs ${credentials.join(', ')}.` : `${name}.`);

const words = (name: string) => {
  const text = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const known: Record<string, Omit<Credential, 'name'>> = {
  accountSid: { label: 'Account SID', kind: 'text' },
  token: { label: 'Auth token', kind: 'secret' },
  from: {
    label: 'Sender',
    kind: 'text',
    placeholder: '+15550100',
    help: 'A number or sender ID your provider lets you use.',
  },
  privateKey: { label: 'Signing key', kind: 'file', help: 'The .p8 file Apple gave you.' },
  keyId: { label: 'Key ID', kind: 'text' },
  teamId: { label: 'Team ID', kind: 'text' },
  bundleId: { label: 'Bundle ID', kind: 'text', placeholder: 'com.example.app' },
  sandbox: {
    label: 'Use Apple’s test service',
    kind: 'switch',
    help: 'For builds you run from Xcode. Leave it off for TestFlight and the App Store.',
  },
  webhookUrl: {
    label: 'Webhook address',
    kind: 'secret',
    help: 'Used when neither the step nor the person has one of their own.',
  },
};

export function credentialsOf(
  channel: string,
  { id, credentials = [], optional = [] }: Provider,
): Credential[] {
  if (channel === 'email')
    return [
      {
        name: 'from',
        label: 'From address',
        kind: 'text',
        placeholder: 'hello@yourcompany.com',
        help: 'Its domain has to be verified. A step can use another address.',
      },
    ];
  return [...credentials, ...optional].map((name) => ({
    name,
    ...(known[name] ?? { label: words(name), kind: 'secret' as const }),
    ...(id === 'plivo' && name === 'accountSid' && { label: 'Auth ID' }),
    ...(optional.includes(name) && { optional: true }),
  }));
}

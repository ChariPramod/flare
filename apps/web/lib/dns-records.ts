export type DnsRecord = {
  record: string;
  name: string;
  host: string;
  type: string;
  status: string;
  value: string;
  priority?: number;
  found?: string[];
  expected?: string | null;
  change?: 'add' | 'replace' | 'remove_others' | null;
  problem?: string | null;
};
export type DnsProvider = { name: string | null; url: string | null; nameservers: string[] };

export const isAbsent = ({ found, problem }: Pick<DnsRecord, 'found' | 'problem'>) =>
  !found?.length && /^No \w+ record exists/.test(problem ?? '');

export function changeText({ change, found }: Pick<DnsRecord, 'change' | 'found'>) {
  if (change === 'remove_others') return 'Remove the other records';
  if (change === 'replace') return 'Replace the value';
  if (change === 'add') return 'Add the record';
  return found?.length ? 'Correct the record' : undefined;
}

const reasons: Record<string, string> = {
  DKIM: 'Signs every email as yours',
  'SPF TXT': 'Says that Flare may send for you',
  'SPF MX': 'Brings bounces back to Flare',
  DMARC: 'Tells providers what to do with fakes',
  Receiving: 'Brings mail for this domain to Flare',
  Tracking: 'Puts your name in tracked links',
};
export const recordReason = ({ record, type }: Pick<DnsRecord, 'record' | 'type'>) =>
  reasons[`${record} ${type}`] ?? reasons[record];

export const instructionsMail = (domain: string, text: string) =>
  `mailto:?subject=${encodeURIComponent(`DNS records for ${domain}`)}&body=${encodeURIComponent(text)}`;

export function dnsInstructions(
  domain: string,
  records: DnsRecord[],
  { zone, provider }: { zone?: string; provider?: DnsProvider } = {},
) {
  const open = records.filter(({ status }) => status !== 'verified');
  const listed = open.length ? open : records;
  const place = provider?.name
    ? ` at ${provider.name}${provider.url ? ` (${provider.url})` : ''}`
    : '';
  const lines = [
    `Hello, please add these DNS records for ${domain}${place}, so we can send email from it.`,
    ...listed.map(({ type, record, name, value, expected, priority, found, change }, index) =>
      [
        `${index + 1}. ${type} record (${record})`,
        `Name: ${name}`,
        `Value: ${expected || value}`,
        priority !== undefined && `Priority: ${priority}`,
        found?.length && `Today it says: ${found.join(' and ')}. ${changeText({ change, found })}.`,
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    ...(zone
      ? [
          `The names are relative to ${zone}. If the provider asks for full names, add .${zone} at the end.`,
        ]
      : []),
  ];
  return lines.join('\n\n');
}

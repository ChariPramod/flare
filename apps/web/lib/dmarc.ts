export type DmarcSource = {
  ip: string;
  messages: number;
  pass: number;
  fail: number;
  quarantined: number;
  rejected: number;
  dkim_domains: string[];
  spf_domains: string[];
  reporters: string[];
  last_reported_at: string;
};
export type Dmarc = {
  domain: string;
  intake: {
    address: string;
    active: boolean;
    record: { type: string; name: string; value: string };
  } | null;
  summary: { reports: number; messages: number; pass: number; fail: number };
  has_more_sources: boolean;
  sources: DmarcSource[];
};
const enough = 100;
const nearlyAll = 0.98;

export const dmarcPolicy = (record?: string) =>
  /(?:^|;)\s*p\s*=\s*(none|quarantine|reject)/i.exec(record ?? '')?.[1]?.toLowerCase();

export const dmarcSteps = [
  {
    policy: 'none',
    label: 'Watch',
    description: 'p=none. Nothing is blocked, you only receive reports.',
  },
  {
    policy: 'quarantine',
    label: 'Fakes go to spam',
    description: 'p=quarantine. Your own emails must all pass before this.',
  },
  {
    policy: 'reject',
    label: 'Fakes are refused',
    description: 'p=reject. Nobody can pretend to be you.',
  },
];
export const withPolicy = (record: string, policy: string) =>
  record.replace(/((?:^|;)\s*p\s*=\s*)\w+/i, `$1${policy}`);

export function sourceNames({ dkim_domains, spf_domains }: DmarcSource) {
  return [...new Set([...dkim_domains, ...spf_domains])];
}

export function sourceAdvice(source: DmarcSource, domain: string) {
  if (!source.fail) return 'Nothing to do. Its emails prove that they come from you.';
  if (source.pass)
    return 'Some emails lose their proof on the way, often because someone forwards them. Look closer only if most of them fail.';
  const other = sourceNames(source).find((name) => name !== domain);
  return other
    ? `It sends in the name of ${other}. If you use this service, set up DKIM for ${domain} there.`
    : 'Nothing proves these emails. If you do not know this sender, someone else is using your domain.';
}

export function nextStep(
  { summary, intake, domain }: Dmarc,
  record = intake?.record.value,
): { title: string; text: string; record?: string } | undefined {
  const { messages, pass } = summary;
  if (!messages) return undefined;
  const policy = dmarcPolicy(record);
  if (pass / messages < nearlyAll)
    return {
      title: 'Find out who fails first',
      text: `Go through the senders that fail below. Set up the ones you know. A stricter policy would stop their emails too.`,
    };
  if (messages < enough)
    return {
      title: 'Wait for more reports',
      text: 'What was reported so far passes. Decide about a stricter policy when more emails were counted.',
    };
  if (policy === 'reject')
    return {
      title: `${domain} is protected`,
      text: 'Mailbox providers refuse emails that only pretend to come from you. Nothing to do.',
    };
  const stricter = policy === 'quarantine' ? 'reject' : 'quarantine';
  return {
    title: 'You can protect the domain now',
    text: `Nearly every email passes. Change \`p=${policy ?? 'none'}\` to \`p=${stricter}\` in the DMARC record, and mailbox providers ${stricter === 'reject' ? 'refuse' : 'send to spam'} what only pretends to come from you.`,
    record: withPolicy(record ?? 'v=DMARC1; p=none', stricter),
  };
}

const text = (stream: ReadableStream) => new Response(stream).text();
const unpack = (bytes: BlobPart, format: 'gzip' | 'deflate-raw') =>
  text(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format)));

function firstZipEntry(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('This zip file is damaged. Download the report again.');
  const entry = view.getUint32(end + 16, true);
  const method = view.getUint16(entry + 10, true);
  const size = view.getUint32(entry + 20, true);
  const local = view.getUint32(entry + 42, true);
  const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
  return { method, bytes: buffer.slice(start, start + size) };
}

export async function reportText(file: Blob) {
  const buffer = await file.arrayBuffer();
  const [first, second] = new Uint8Array(buffer);
  if (first === 0x1f && second === 0x8b) return unpack(buffer, 'gzip');
  if (first !== 0x50 || second !== 0x4b) return new TextDecoder().decode(buffer);
  const { method, bytes } = firstZipEntry(buffer);
  return method ? unpack(bytes, 'deflate-raw') : new TextDecoder().decode(bytes);
}

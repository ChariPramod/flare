export type TimelineEntry = {
  at: string;
  type: string;
  summary: string;
  recipient?: string;
  data?: Record<string, unknown>;
};
type SmtpStep = {
  step: string;
  code: number | null;
  reply: string | null;
  ms: number | null;
};
export type SmtpExchange = {
  at: string;
  server: string;
  ip: string | null;
  tls: string | null;
  steps: SmtpStep[];
  duration: number;
};
export type TimelineItem = TimelineEntry | SmtpExchange;
export type Help = { meaning: string; next: string; href?: string; link?: string };

const stepNames: Record<string, string> = {
  connect: 'Connect',
  greeting: 'Server greeting',
  ehlo: 'Say hello (EHLO)',
  helo: 'Say hello (HELO)',
  starttls: 'Ask for encryption (STARTTLS)',
  tls: 'Encrypt the connection',
  auth: 'Sign in (AUTH)',
  mail_from: 'Name the sender (MAIL FROM)',
  rcpt_to: 'Name the recipient (RCPT TO)',
  data: 'Ask to send the email (DATA)',
  message: 'Send the email',
  quit: 'Say goodbye (QUIT)',
};
export const stepName = (step: string) => stepNames[step.toLowerCase()] ?? step;

export function timelineItems(entries: TimelineEntry[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  const open = new Map<string, SmtpExchange>();
  for (const entry of entries) {
    if (entry.type === 'attempt.started') open.clear();
    if (entry.type !== 'smtp.step') {
      items.push(entry);
      continue;
    }
    const { destination, host, ip, tls, ...step } = entry.data as SmtpStep & {
      destination: string;
      host: string | null;
      ip: string | null;
      tls: string | null;
    };
    const key = `${destination}/${host}/${ip}`;
    let exchange = open.get(key);
    if (!exchange) {
      exchange = { at: entry.at, server: host ?? destination, ip, tls, steps: [], duration: 0 };
      open.set(key, exchange);
      items.push(exchange);
    }
    exchange.steps.push(step);
    exchange.duration += step.ms ?? 0;
  }
  return items;
}

export const isRefused = (step: SmtpStep) => (step.code ?? 0) >= 400;

export function exchangeResult({ server, steps }: SmtpExchange) {
  const accepted = steps.some(
    (step) => step.step === 'message' && step.code !== null && step.code < 300,
  );
  const refused = steps.filter((step) => step.step === 'rcpt_to' && isRefused(step)).length;
  if (accepted)
    return {
      ok: true,
      title: refused
        ? `${server} accepted the email but refused ${refused} ${refused === 1 ? 'recipient' : 'recipients'}`
        : `${server} accepted the email`,
    };
  return { ok: false, title: `${server} did not accept the email` };
}

const replies: [RegExp, string, string][] = [
  [
    /^.\.1\.(0|1|6|10)$/,
    'The mailbox does not exist.',
    'Check the address for typos, then remove it from your lists.',
  ],
  [
    /^.\.1\.2$/,
    'The domain of this address does not accept email.',
    'Check the part after the @ for typos.',
  ],
  [/^.\.1\.3$/, 'The address is not valid.', 'Correct the address or remove it from your lists.'],
  [/^.\.2\.1$/, 'The mailbox is disabled.', 'Remove the address from your lists.'],
  [
    /^.\.2\.2$/,
    'The mailbox is full.',
    'Send again in a few days, or ask the recipient for another address.',
  ],
  [
    /^.\.(2\.3|3\.4)$/,
    'The email is too large for this mailbox.',
    'Send links instead of attachments.',
  ],
  [
    /^.\.4\./,
    'The receiving server could not be reached in time.',
    'Check the recipient’s domain, then send again later.',
  ],
  [
    /^.\.7\.2\d$/,
    'The receiving server could not confirm that the email comes from your domain, or does not trust it yet.',
    'Fix every SPF, DKIM and DMARC problem shown on the domain’s page.',
  ],
  [
    /^.\.7\./,
    'The receiving server refused the email by policy, usually because of your reputation or the content.',
    'Check the domain’s health, then look for links or wording that filters block.',
  ],
  [
    /^.\.6\./,
    'The receiving server refused the content of the email.',
    'Remove unusual attachments, then send again.',
  ],
];

const events: Record<string, Help> = {
  'email.bounced': {
    meaning: 'The receiving server refused the email.',
    next: 'Read the server’s reply. If it keeps happening, send that reply to the mailbox provider.',
  },
  'email.delivery_delayed': {
    meaning: 'The receiving server asked Flare to try again later.',
    next: 'Nothing to do. Flare tries again on its own.',
  },
  'email.failed': {
    meaning: 'Flare stopped trying to deliver this email.',
    next: 'Fix the reason shown here, then send the email again.',
  },
  'email.suppressed': {
    meaning: 'The address is on your suppression list, usually after a bounce or a spam complaint.',
    next: 'Find out why it was added. Remove it only if the recipient expects your email.',
    href: '/suppressions',
    link: 'Open suppressions',
  },
  'email.complained': {
    meaning: 'The recipient marked the email as spam, so Flare stops sending to this address.',
    next: 'Send only to people who asked for these emails, and make unsubscribing easy.',
  },
  'email.held': {
    meaning: 'Flare kept the email and has not sent it yet.',
    next: 'Flare sends it on its own once the reason shown here is resolved.',
  },
  'webhook.failed': {
    meaning: 'Your endpoint did not accept the event. The email itself is not affected.',
    next: 'Read the endpoint’s answer, fix it, then replay the event.',
    href: '/webhooks',
    link: 'Open webhooks',
  },
};
const ambiguous: Help = {
  meaning: 'The connection ended before the server confirmed the email, so it may have arrived.',
  next: 'Ask the recipient whether it arrived before you send it again.',
};
const unverified: Help = {
  meaning: 'The sending domain is not verified.',
  next: 'Fix its DNS records. Flare then sends the email on its own.',
  href: '/domains',
  link: 'Open domains',
};

export function explain(entry: TimelineEntry): Help | undefined {
  const help = events[entry.type];
  if (entry.type === 'email.failed' && entry.data?.ambiguous) return ambiguous;
  if (entry.type === 'email.held' && entry.data?.reason === 'domain_unverified') return unverified;
  if (!['email.bounced', 'email.delivery_delayed', 'email.failed'].includes(entry.type))
    return help;
  const code = /\b[245]\.\d{1,3}\.\d{1,3}\b/.exec(`${entry.summary} ${JSON.stringify(entry.data)}`);
  const known = code && replies.find(([pattern]) => pattern.test(code[0]));
  if (!known || !help) return help;
  return {
    meaning: known[1],
    next: entry.type === 'email.delivery_delayed' ? help.next : known[2],
  };
}

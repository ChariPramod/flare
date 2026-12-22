export type ReceivingRule = {
  id: string;
  recipient: string;
  forward: { from: string; to: string[] } | null;
  webhook_id: string | null;
  inbox_id: string | null;
  enabled: boolean;
  created_at: string;
};
export type ReceivingWebhook = { id: string; name: string | null; endpoint: string };
export type RuleCondition = {
  condition: 'recipient' | 'rule' | 'message';
  expected: string;
  found: string;
  matched: boolean;
};
export type ReceivedView = {
  from: string;
  to: string[];
  cc: string[];
  reply_to: string[];
  simulated: boolean;
  spam: { verdict: string; reasons: string[] } | null;
  authentication?: { spf: string; dkim: string; dmarc: string } | null;
  text?: string | null;
};

export const recipientText = (rule: ReceivingRule) =>
  rule.recipient.startsWith('*@') ? `Everything at ${rule.recipient.slice(2)}` : rule.recipient;

export function targetText(rule: ReceivingRule, webhooks: ReceivingWebhook[] = []) {
  if (rule.forward) return rule.forward.to.join(', ');
  if (rule.inbox_id) return 'Team inbox';
  const webhook = webhooks.find(({ id }) => id === rule.webhook_id);
  return webhook ? webhook.name || webhook.endpoint : 'Webhook';
}

export function rulePattern(typed: string, domain: string) {
  const value = typed.trim().toLowerCase();
  if (!value) return { pattern: `*@${domain}`, problem: '' };
  const [name, other, ...more] = value.split('@');
  if (!name || more.length || /\s/.test(value))
    return { pattern: '', problem: 'Enter the part before the @, such as support.' };
  if (other !== undefined && other !== domain)
    return { pattern: '', problem: `Use an address at ${domain}.` };
  return { pattern: `${name}@${domain}`, problem: '' };
}

export function conditionText({ condition, expected, found, matched }: RuleCondition) {
  if (condition === 'recipient')
    return matched
      ? `It was sent to ${found}, which ${expected} covers.`
      : `It was sent to ${found}, and the rule is for ${expected}.`;
  if (condition === 'rule') return matched ? 'The rule is on.' : 'The rule is off.';
  if (matched) return 'It is an ordinary message.';
  return `It is not forwarded, to avoid a loop: ${found}.`;
}

const line = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();

export const rawMessage = (from: string, to: string) =>
  `From: ${line(from)}\r\nTo: ${line(to)}\r\nSubject: Rule test\r\n\r\nRule test\r\n`;

const bare = (address: string) =>
  (address.match(/<([^<>]+)>$/)?.[1] ?? address).trim().toLowerCase();

export function replyRecipients(view: ReceivedView, received: string) {
  const to = view.reply_to.length ? view.reply_to : [view.from];
  const known = new Set([...to, received].map(bare));
  const others = [...view.to, ...view.cc].filter((address) => {
    const fresh = !known.has(bare(address));
    known.add(bare(address));
    return fresh;
  });
  return { to, others };
}

type Named = { id: string | null; name?: string | null };
type Entered = Named & { run_id?: string | null; status?: string | null };
export type ContactEvent = {
  id: string;
  type: string;
  created_at: string;
  email?: {
    id: string | null;
    subject?: string | null;
    link?: string;
    reason?: string;
  };
  broadcast?: Named;
  segment?: Named;
  topic?: Named;
  automation?: Entered;
};
export type EventStory = {
  tone: 'sage' | 'blue' | 'amber' | 'red' | 'faint';
  before: string;
  subject?: string;
  after?: string;
  href?: string;
  detail?: string;
  run?: { href: string; status: string };
};

const mail: Record<string, [tone: EventStory['tone'], before: string, after?: string]> = {
  sent: ['faint', 'Sent'],
  delivered: ['blue', 'Received'],
  opened: ['sage', 'Opened'],
  clicked: ['sage', 'Clicked a link in'],
  bounced: ['red', '', 'came back'],
  complained: ['red', 'Marked', 'as spam'],
  suppressed: ['red', '', 'was not sent, the address is blocked'],
  failed: ['red', '', 'could not be sent'],
  rejected: ['red', '', 'was refused'],
  delivery_delayed: ['amber', '', 'is delayed'],
  unsubscribed: ['faint', 'Unsubscribed from'],
};
const others: Record<
  string,
  [tone: EventStory['tone'], before: string, kind?: 'segment' | 'topic' | 'automation']
> = {
  'contact.subscribed': ['sage', 'Subscribed'],
  'contact.unsubscribed': ['amber', 'Unsubscribed'],
  'segment.added': ['faint', 'Added to the list', 'segment'],
  'segment.removed': ['faint', 'Removed from the list', 'segment'],
  'topic.opted_in': ['sage', 'Chose to receive', 'topic'],
  'topic.opted_out': ['amber', 'Chose not to receive', 'topic'],
  'automation.started': ['blue', 'Entered the automation', 'automation'],
};
const places = {
  segment: (id: string) => `/audience/contacts?list_id=${id}`,
  topic: (id: string) => `/audience/contacts?topic_id=${id}`,
  automation: (id: string) => `/automations/${id}`,
};

export function eventStory({ type, email, ...event }: ContactEvent): EventStory {
  if (email) {
    const kind = type.replace('email.', '');
    const words = kind.replaceAll('_', ' ');
    const [tone, before, after] = mail[kind] ?? ['faint', '', words];
    return {
      tone,
      before,
      after,
      subject: email.subject || 'an email without a subject',
      href: email.id ? `/emails/${email.id}` : undefined,
      detail: email.link ?? email.reason,
    };
  }
  const known = others[type];
  if (!known) {
    const words = type.replace(/[._]/g, ' ');
    return { tone: 'faint', before: words.charAt(0).toUpperCase() + words.slice(1) };
  }
  const [tone, before, kind] = known;
  const item = kind && event[kind];
  if (!item) return { tone, before };
  const entered = kind === 'automation' ? event.automation : undefined;
  return {
    tone,
    before,
    subject: item.name || 'one that was deleted',
    href: item.id && item.name ? places[kind](item.id) : undefined,
    ...(entered?.run_id && {
      run: { href: `/automations/runs/${entered.run_id}`, status: entered.status ?? '' },
    }),
  };
}

export function visibleEvents(events: ContactEvent[]) {
  const arrived = new Set(
    events.filter(({ type }) => type === 'email.delivered').map(({ email }) => email?.id),
  );
  return events.filter(({ type, email }) => type !== 'email.sent' || !arrived.has(email?.id));
}

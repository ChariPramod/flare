import { blockedText } from './contacts';

export type Erasure = {
  removed: { emails: number };
  kept: {
    suppression: string | null;
    audit_logs: number;
    received_emails: number;
    subscribers: number;
    opt_out: boolean;
  };
};
export type Kept = { text: string; href?: string; link?: string };
const amount = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en')} ${count === 1 ? one : many}`;

export function keptAfter({ kept }: Erasure): Kept[] {
  const found: (Kept | false | 0 | '' | null)[] = [
    kept.suppression && {
      text: `The address stays on your list of blocked addresses, so nobody writes to it again. ${blockedText(kept.suppression)}`,
      href: '/suppressions',
      link: 'See blocked addresses',
    },
    kept.opt_out && {
      text: 'Flare remembers, without the address itself, that this person unsubscribed. If a later import brings them back, they stay unsubscribed.',
    },
    kept.received_emails && {
      text: `${amount(kept.received_emails, 'email')} from this person in your inbox. Delete them there if you need to.`,
      href: '/inbox',
      link: 'Open the inbox',
    },
    kept.subscribers && {
      text: `${amount(kept.subscribers, 'subscriber')} with this address in your notifications.`,
      href: '/subscribers',
      link: 'See subscribers',
    },
    kept.audit_logs && {
      text: `${amount(kept.audit_logs, 'entry', 'entries')} in the record of what your team did.`,
    },
  ];
  return found.filter((item) => item !== null && typeof item === 'object');
}

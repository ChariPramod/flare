const labels: Record<string, string> = {
  held: 'On hold',
  complained: 'Marked as spam',
  delivery_delayed: 'Delivery delayed',
};

export function deliveryLabel(status: string) {
  const text = labels[status] ?? status.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const problemStatuses = [
  'bounced',
  'complained',
  'failed',
  'suppressed',
  'delivery_delayed',
];

type Progress = {
  status: string;
  next_attempt_at?: string | null;
  recipients: { status: string }[];
  attempts: unknown[];
};
export type StatusStory = { title: string; text: string; next?: string };

export function statusStory(
  { status, next_attempt_at, recipients, attempts }: Progress,
  now = Date.now(),
): StatusStory | undefined {
  const waiting = recipients.some((recipient) => recipient.status === 'queued');
  const later = next_attempt_at && Date.parse(next_attempt_at) > now ? next_attempt_at : undefined;
  switch (status) {
    case 'scheduled':
      return {
        title: 'Scheduled',
        text: 'Flare keeps this email and sends it at the time you chose. Until then you can change the time or cancel it.',
      };
    case 'queued':
      return attempts.length && later
        ? {
            title: 'Waiting to try again',
            text: 'The last try did not go through. Flare tries again on its own.',
            next: later,
          }
        : { title: 'Queued', text: 'Flare has this email and sends it in a moment.', next: later };
    case 'sent':
      return {
        title: 'Sent, waiting for confirmation',
        text: 'The email left Flare and the next mail server took it. This changes to Delivered when the recipient’s server confirms it. If your mail server never reports back, it stays at Sent.',
        ...(waiting && { next: later }),
      };
    case 'delivery_delayed':
      return waiting
        ? {
            title: 'Delivery delayed',
            text: 'The receiving server asked to try again later. Flare does that on its own.',
            next: later,
          }
        : {
            title: 'Delivery delayed',
            text: 'The email left Flare, but the receiving server has not taken it yet. The mail server that holds it keeps trying.',
          };
    case 'delivered':
      return {
        title: 'Delivered',
        text: 'The recipient’s mail server confirmed that it has the email. Whether it landed in the inbox or in spam is not known.',
      };
    default:
      return undefined;
  }
}

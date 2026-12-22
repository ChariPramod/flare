export type DeliverySettings = {
  delivery_mode: 'live' | 'capture' | 'redirect';
  redirect_to: string | null;
};
export const modes = {
  live: {
    label: 'Live',
    tone: 'sage',
    help: 'Emails go to their real recipients.',
    confirm: 'From now on, emails from this environment reach their real recipients.',
  },
  capture: {
    label: 'Capture',
    tone: 'amber',
    help: 'Nothing is sent. Every email is kept in the test inbox.',
    confirm:
      'Recipients stop receiving email from this environment until you switch it back to live.',
  },
  redirect: {
    label: 'Redirect',
    tone: 'amber',
    help: 'Every email goes to one address of yours, instead of its real recipients.',
    confirm:
      'Every email from this environment goes to this address instead of its real recipients.',
  },
} as const;

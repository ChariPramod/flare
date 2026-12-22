import { roleLabel } from './navigation';
import { byDay } from './side-panel/sections/activity';
import { clock } from './side-panel/sections/numbers';

export type AuditEntry = {
  id: string;
  actor_id: string | null;
  action: string;
  resource_id: string | null;
  metadata?: Record<string, unknown> | null;
  created_at: string;
};
export type Names = ReadonlyMap<string, string>;
export type Told = {
  id: string;
  kind: string;
  who: string;
  what: string;
  times: number;
  time: string;
  dateTime: string;
  failed: boolean;
};

const kinds: Record<string, { label: string; one: string }> = {
  api_key: { label: 'API keys', one: 'an API key' },
  automation: { label: 'Automations', one: 'an automation' },
  broadcast: { label: 'Campaigns', one: 'a campaign' },
  contact: { label: 'Contacts', one: 'a contact' },
  dead_letter: { label: 'Dead letters', one: 'a dead letter' },
  domain: { label: 'Domains', one: 'a domain' },
  environment: { label: 'Environments', one: 'an environment' },
  integration: { label: 'Integrations', one: 'an integration' },
  layout: { label: 'Layouts', one: 'a layout' },
  member: { label: 'Team', one: 'a team member' },
  mfa: { label: 'Two-factor', one: 'two-factor authentication' },
  publication: { label: 'Publishing', one: 'a publication' },
  session: { label: 'Sessions', one: 'a session' },
  suppression: { label: 'Suppressions', one: 'a suppressed address' },
  template: { label: 'Templates', one: 'a template' },
  translation: { label: 'Translations', one: 'a translation' },
  webhook: { label: 'Webhooks', one: 'a webhook' },
  workflow: { label: 'Workflows', one: 'a workflow' },
};

const plain = (value: string) => value.replaceAll(/[._-]/g, ' ').trim();
const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

export const kindOf = (action: string) => action.split('.')[0]!;

export function kindLabel(kind: string) {
  const words = plain(kind);
  return kinds[kind]?.label ?? words.charAt(0).toUpperCase() + words.slice(1);
}

function thing(entry: AuditEntry, names: Names) {
  const kind = kindOf(entry.action);
  const name = entry.resource_id ? names.get(entry.resource_id) : undefined;
  const one = kinds[kind]?.one ?? `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${plain(kind)}`;
  return name ? `the ${one.replace(/^an? /, '')} “${name}”` : one;
}

export function predicate(entry: AuditEntry, names: Names): string {
  const { action, resource_id: id, metadata } = entry;
  const person = (id && names.get(id)) || 'someone';
  const email = text(metadata?.email);
  const version = metadata?.version;
  switch (action) {
    case 'member.invited':
      return 'invited someone to the team';
    case 'member.joined':
      return 'joined the team';
    case 'member.removed':
      return `removed ${person} from the team`;
    case 'member.password_reset':
      return 'set a new password';
    case 'member.role_changed': {
      const role = text(metadata?.role);
      return `changed the role of ${person}${role ? ` to ${roleLabel(role).toLowerCase()}` : ''}`;
    }
    case 'suppression.created':
      return `stopped email to ${email ?? 'an address'}`;
    case 'suppression.removed':
      return `allowed email to ${email ?? 'an address'} again`;
    case 'publication.accepted':
      return 'published changes to Production';
    case 'publication.item_completed':
      return `published ${id ? `“${id}”` : 'an item'} to Production`;
    case 'publication.retried':
      return 'tried a publication again';
    case 'contact.preferences_updated':
      return 'updated the preferences of a contact';
    case 'webhook.secret_rotated':
      return 'replaced the signing secret of a webhook';
    case 'webhook.test_requested':
      return 'sent a test to a webhook';
    case 'webhook.replayed':
      return 'sent a webhook event again';
    case 'api_key.rotated':
      return `replaced ${thing(entry, names)}`;
    case 'session.revoked':
      return 'signed out a session';
    case 'broadcast.test_accepted':
      return 'sent a test of a campaign';
    case 'template.campaign_version_created':
      return 'saved the email of a campaign';
  }
  if (action.endsWith('.version_created'))
    return version
      ? `saved version ${String(version)} of ${thing(entry, names)}`
      : `saved a new version of ${thing(entry, names)}`;
  if (action.startsWith('dead_letter.') && action.endsWith('.redriven'))
    return 'tried a failed operation again';
  const [, ...rest] = action.split('.');
  const verb = plain(rest.join(' '));
  return verb ? `${verb} ${thing(entry, names)}` : plain(action);
}

export function tellByDay(rows: AuditEntry[], actors: Names, names: Names, now: Date) {
  return byDay(rows, now).map(({ label, items }) => {
    const told: Told[] = [];
    for (const entry of items) {
      const who =
        (entry.actor_id && actors.get(entry.actor_id)) || (entry.actor_id ? 'Someone' : 'Flare');
      const what = predicate(entry, names);
      const last = told.at(-1);
      if (last?.who === who && last.what === what) last.times += 1;
      else
        told.push({
          id: entry.id,
          kind: kindOf(entry.action),
          who,
          what,
          times: 1,
          time: clock(new Date(entry.created_at)),
          dateTime: entry.created_at,
          failed: /fail|reject|suspend/.test(entry.action),
        });
    }
    return { label, items: told };
  });
}

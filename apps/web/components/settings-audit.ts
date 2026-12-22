import { hrefOf, type ConnectionKind } from '../lib/connections';
import { roleLabel } from './navigation';
import { byDay } from './side-panel/sections/activity';
import { clock } from './side-panel/sections/numbers';

export type AuditEntry = {
  id: string;
  action: string;
  actor: { type: string; id: string | null; name: string | null };
  resource_id: string | null;
  resource?: { type: string; id: string; name: string | null } | null;
  metadata?: Record<string, unknown> | null;
  created_at: string;
};
export type Told = {
  id: string;
  kind: string;
  who: string;
  what: string;
  times: number;
  time: string;
  dateTime: string;
  failed: boolean;
  href?: string;
};

const things: Record<string, string> = {
  alert_rule: 'an alert',
  api_key: 'an API key',
  automation: 'an automation',
  automation_run: 'an automation run',
  broadcast: 'a campaign',
  contact: 'a contact',
  contact_import: 'a contact import',
  contact_property: 'a contact field',
  dead_letter: 'a dead letter',
  dmarc_report: 'a DMARC report',
  domain: 'a domain',
  environment: 'an environment',
  event: 'an event',
  forwarding_rule: 'a forwarding rule',
  integration: 'an integration',
  layout: 'a layout',
  member: 'a team member',
  mfa: 'two-factor authentication',
  publication: 'a publication',
  receiving_rule: 'a receiving rule',
  segment: 'a segment',
  session: 'a session',
  suppression: 'a suppressed address',
  template: 'a template',
  topic: 'a topic',
  translation: 'a translation',
  webhook: 'a webhook',
  workflow: 'a workflow',
  workflow_run: 'a workflow run',
  workflow_topic: 'a topic',
};

export const auditKinds = [
  { value: 'alert_rule', label: 'Alerts' },
  { value: 'api_key', label: 'API keys' },
  { value: 'automation', label: 'Automations' },
  { value: 'broadcast', label: 'Campaigns' },
  { value: 'contact', label: 'Contacts' },
  { value: 'domain', label: 'Domains' },
  { value: 'environment', label: 'Environments' },
  { value: 'integration', label: 'Integrations' },
  { value: 'publication', label: 'Publishing' },
  { value: 'settings', label: 'Settings' },
  { value: 'session', label: 'Sign-ins' },
  { value: 'suppression', label: 'Suppressions' },
  { value: 'member', label: 'Team and accounts' },
  { value: 'template', label: 'Templates' },
  { value: 'mfa', label: 'Two-factor' },
  { value: 'webhook', label: 'Webhooks' },
  { value: 'workflow', label: 'Workflows' },
];

const plain = (value: string) => value.replaceAll(/[._-]/g, ' ').trim();
const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

export const kindOf = (action: string) => action.split('.')[0]!;

const namedByTheirId = ['workflow', 'translation'];

function thing({ action, resource, resource_id: id }: AuditEntry) {
  const kind = kindOf(action);
  const name = resource?.name ?? (namedByTheirId.includes(kind) ? id : null);
  const one = things[kind] ?? `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${plain(kind)}`;
  return name ? `the ${one.replace(/^an? /, '')} “${name}”` : one;
}

const count = (value: unknown, one: string, many: string) =>
  Number(value) > 0
    ? `${Number(value).toLocaleString('en')} ${Number(value) === 1 ? one : many}`
    : many;

export function predicate(entry: AuditEntry): string {
  const { action, resource_id: id, metadata } = entry;
  const person = entry.resource?.name || 'someone';
  const email = text(metadata?.email);
  const version = metadata?.version;
  switch (action) {
    case 'member.invited':
      return `invited ${email ?? person} to the team`;
    case 'member.invitation_revoked':
      return `revoked the invitation of ${person}`;
    case 'member.renamed':
      return 'changed their name';
    case 'member.password_changed':
      return 'changed their password';
    case 'member.recovery_codes_replaced':
      return 'got new recovery codes';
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
      return `replaced ${thing(entry)}`;
    case 'session.revoked':
      return metadata?.others ? 'signed out all their other devices' : 'signed out a device';
    case 'subscribers.imported':
      return `imported ${count(id, 'subscriber', 'subscribers')}`;
    case 'suppressions.imported':
      if (metadata?.added === 0) return 'imported addresses that were already suppressed';
      return `stopped email to ${count(metadata?.added, 'imported address', 'imported addresses')}`;
    case 'topics.updated':
      return 'changed the topics';
    case 'workflow_topic.subscribers_changed':
      return `changed who follows ${thing(entry)}`;
    case 'organization.updated':
    case 'organization.renamed':
      return 'renamed the organization';
    case 'settings.updated':
      return 'changed the settings';
    case 'contact.erased':
      return 'erased a contact and their data';
    case 'domain.claim_started':
      return `started to claim ${thing(entry)}`;
    case 'domain.dkim_rotation_started':
      return `started to replace the signing key of ${thing(entry)}`;
    case 'broadcast.test_accepted':
      return 'sent a test of a campaign';
    case 'template.campaign_version_created':
      return 'saved the email of a campaign';
  }
  if (action.endsWith('.version_created'))
    return version
      ? `saved version ${String(version)} of ${thing(entry)}`
      : `saved a new version of ${thing(entry)}`;
  if (action.startsWith('dead_letter.') && action.endsWith('.redriven'))
    return 'tried a failed operation again';
  const [, ...rest] = action.split('.');
  const verb = plain(rest.join(' '));
  return verb ? `${verb} ${thing(entry)}` : plain(action);
}

const named: Record<string, ConnectionKind> = {
  api_key: 'api-key',
  automation: 'automation',
  broadcast: 'broadcast',
  contact: 'contact',
  domain: 'domain',
  integration: 'integration',
  template: 'template',
  webhook: 'webhook',
};
const places: Record<string, string> = {
  alert_rule: '/alerts',
  environment: '/environments',
  layout: '/layouts',
  member: '/team',
  mfa: '/settings/security',
  organization: '/settings/workspace',
  settings: '/settings/sending',
  topic: '/audience/topics',
  workflow_topic: '/topics',
};

export function auditHref({ action, resource_id: id, resource, metadata }: AuditEntry) {
  const kind = kindOf(action);
  if (/\.(deleted|erased)$/.test(action)) return undefined;
  if (kind === 'suppression' || kind === 'suppressions')
    return hrefOf('suppression', { id: text(metadata?.email) });
  if (kind === 'workflow' && id) return hrefOf('workflow', { id });
  if (kind === 'translation' && id) {
    const [workflow, locale] = id.split('/');
    return hrefOf('translation', { id: locale, parent_id: workflow });
  }
  if (kind === 'dmarc_report')
    return hrefOf('dmarc-report', { id, parent_id: text(metadata?.domain_id) });
  if (kind === 'template' && text(metadata?.campaign_id))
    return hrefOf('broadcast', { id: text(metadata?.campaign_id) });
  if (named[kind]) return id && resource?.name ? hrefOf(named[kind], { id }) : undefined;
  return places[kind];
}

function whoOf({ actor }: AuditEntry) {
  if (actor.type === 'system') return 'Flare';
  if (actor.type === 'api_key') return actor.name ? `API key “${actor.name}”` : 'An API key';
  return actor.name || 'Someone';
}

export function tellByDay(rows: AuditEntry[], now: Date) {
  return byDay(rows, now).map(({ label, items }) => {
    const told: Told[] = [];
    for (const entry of items) {
      const who = whoOf(entry);
      const what = predicate(entry);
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
          href: auditHref(entry),
        });
    }
    return { label, items: told };
  });
}

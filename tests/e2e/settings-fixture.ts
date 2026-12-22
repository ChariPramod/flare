import { randomUUID } from 'node:crypto';
import { environmentsFixture, resetEnvironments } from './environments-fixture.js';
import { fixtureUrl } from './origins.js';
import { testerId } from './workspace-view.js';

type Row = Record<string, unknown>;
type Session = Row & { id: string; current: boolean };
type Key = Row & {
  id: string;
  expires_at: string | null;
  revoked_at: string | null;
  replaced_by: string | null;
};
type Invite = Row & { id: string };
type Change = Row & { id: string; action: string; created_at: string; actor: { id: string } };
type Person = { id: string; name: string; email: string; mfa_enabled: boolean };
export type SettingsAnswer = { body: unknown; status?: number; csv?: boolean };

const id = (last: string) => `00000000-0000-4000-8000-000000000${last}`;
const day = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const failure = (status: number, name: string, message: string, hint?: string): SettingsAnswer => ({
  status,
  body: { statusCode: status, name, message, ...(hint && { hint }) },
});
const missing = (what: string) => failure(404, 'not_found', `${what} not found`);
const list = (data: Row[], has_more = false): SettingsAnswer => ({
  body: { object: 'list', has_more, data },
});
const without = (row: Row, ...names: string[]) =>
  Object.fromEntries(Object.entries(row).filter(([name]) => !names.includes(name)));

let password = '';
let sessions: Session[] = [];
let keys: Key[] = [];
let invites: Invite[] = [];
let people: Row[] = [];
let changes: Change[] = [];
let firstName: string | undefined;

export function resetSettingsFixture(user?: Person) {
  firstName ??= user?.name;
  if (user && firstName) user.name = firstName;
  password = 'browser-test-password';
  const session = (last: string, agent: string, hours: number, current = false) => ({
    object: 'session',
    id: id(last),
    current,
    created_at: ago(9 * day),
    created_ip: '203.0.113.7',
    user_agent: agent,
    last_used_at: ago(hours * 60 * 60 * 1000),
    last_used_ip: `203.0.113.${last.slice(1)}`,
    expires_at: ago(-20 * day),
  });
  sessions = [
    session(
      '711',
      'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/143.0 Safari/537.36',
      0,
      true,
    ),
    session('712', 'Mozilla/5.0 (iPhone) AppleWebKit/605.1 Version/19.0 Mobile Safari/604.1', 5),
    session('713', 'Mozilla/5.0 (Windows NT 10.0) Gecko/20100101 Firefox/146.0', 48),
  ];
  keys = [];
  invites = [];
  people = [];
  changes = [];
  resetEnvironments();
}

function fill() {
  keys = [
    {
      id: id('721'),
      name: 'Shop server',
      prefix: 'fl_shopserv',
      permission: 'sending_access',
      domain_id: null,
      can_manage_keys: false,
      rate_limit: null,
      rate_burst: null,
      allowed_ips: ['203.0.113.9/32'],
      allow_publish: false,
      created_at: ago(30 * day),
      last_used_at: ago(60 * 1000),
      last_used_ip: '203.0.113.9',
      expires_at: ago(-3 * day),
      revoked_at: null,
      replaced_by: null,
    },
  ];
  keys.push(
    {
      ...keys[0]!,
      id: id('722'),
      name: 'Autumn import',
      prefix: 'fl_autumnim',
      expires_at: ago(4 * day),
    },
    {
      ...keys[0]!,
      id: id('723'),
      name: 'Old shop server',
      prefix: 'fl_oldshops',
      expires_at: null,
      revoked_at: ago(2 * day),
      replaced_by: id('721'),
    },
  );
  invites = ['admin', 'viewer'].map((role, index) => ({
    id: id(`73${index}`),
    email: `${role}@example.test`,
    role,
    expires_at: ago(-6 * day),
    created_at: ago(day),
    invited_by: 'Browser tester',
  }));
  people = [
    {
      id: testerId,
      name: 'Browser tester',
      email: 'tester@example.test',
      role: 'owner',
      created_at: ago(90 * day),
      last_seen_at: ago(60 * 1000),
    },
    {
      id: id('0ab'),
      name: 'Sam Viewer',
      email: 'sam@example.test',
      role: 'viewer',
      created_at: ago(30 * day),
      last_seen_at: null,
    },
  ];
  changes = Array.from({ length: 20 }, (_, index) => ({
    object: 'audit_log',
    id: id(`8${String(index).padStart(2, '0')}`),
    created_at: ago(index * 60 * 1000),
    ...(index % 2
      ? {
          action: 'api_key.created',
          actor: { type: 'api_key', id: id('721'), name: 'Shop server' },
          resource_id: id('721'),
          resource: { type: 'api_key', id: id('721'), name: `Key ${index}` },
        }
      : {
          action: 'domain.created',
          actor: { type: 'person', id: id('0aa'), name: 'Browser tester' },
          resource_id: id('741'),
          resource: { type: 'domain', id: id('741'), name: `shop${index}.example.test` },
        }),
    metadata: {},
  }));
}

function account(path: string, method: string, body: Row, user: Person, recovery: Set<string>) {
  if (path === '/me' && method === 'GET')
    return {
      body: { object: 'identity', type: 'person', api_url: fixtureUrl, person: user },
    };
  if (path === '/me' && method === 'PATCH') {
    user.name = String(body.name);
    return { body: { object: 'person', ...user } };
  }
  if (path === '/me/password') {
    if (body.current_password !== password)
      return failure(401, 'invalid_credentials', 'The password is not correct.', 'Try again.');
    password = String(body.new_password);
    const ended = sessions.length - 1;
    sessions = sessions.filter(({ current }) => current);
    return { body: { object: 'person', id: user.id, sessions_revoked: ended } };
  }
  if (path === '/me/recovery-codes') {
    if (body.password !== password || (body.code !== '123456' && !recovery.has(String(body.code))))
      return failure(401, 'mfa_required', 'A valid MFA or recovery code is required');
    recovery.clear();
    const codes = Array.from({ length: 10 }, (_, index) => `browser-renewed-${index}`);
    codes.forEach((code) => recovery.add(code));
    return { body: { object: 'recovery_codes', recovery_codes: codes } };
  }
}

function signedIn(path: string, method: string) {
  if (path === '/sessions') return list(sessions);
  if (path === '/sessions/revoke-others') {
    const revoked = sessions.length - 1;
    sessions = sessions.filter(({ current }) => current);
    return { body: { object: 'session', revoked } };
  }
  if (path.startsWith('/sessions/') && method === 'DELETE') {
    const gone = path.split('/')[2];
    if (!sessions.some((row) => row.id === gone)) return missing('Session');
    sessions = sessions.filter((row) => row.id !== gone);
    return { body: { object: 'session', id: gone, deleted: true } };
  }
}

const statusOf = ({ expires_at, revoked_at, replaced_by }: Key) => {
  const over = expires_at !== null && Date.parse(expires_at) <= Date.now();
  return revoked_at || (over && replaced_by) ? 'revoked' : over ? 'expired' : 'active';
};
const rootKey = (row: Key) => ({ object: 'api_key', ...row, status: statusOf(row) });
const newKeyFields = [
  'name',
  'permission',
  'domain_id',
  'can_manage_keys',
  'rate_limit',
  'rate_burst',
  'expires_at',
  'allowed_ips',
  'allow_publish',
];
const changedKeyFields = ['name', 'allowed_ips', 'rate_limit', 'rate_burst', 'expires_at'];
const unknownField = (body: Row, known: string[]) => {
  const name = Object.keys(body).find((field) => !known.includes(field));
  return name && failure(422, 'validation_error', `Unknown field \`${name}\`.`);
};
function issue(row: Row) {
  const key: Key = {
    domain_id: null,
    can_manage_keys: false,
    rate_limit: null,
    rate_burst: null,
    allowed_ips: [],
    allow_publish: false,
    expires_at: null,
    ...row,
    id: randomUUID(),
    prefix: `fl_browser${keys.length}`,
    created_at: new Date().toISOString(),
    last_used_at: null,
    last_used_ip: null,
    revoked_at: null,
    replaced_by: null,
  };
  keys.unshift(key);
  return { ...rootKey(key), token: `fl_browser${keys.length - 1}_contract_key_only` };
}

function apiKeys(path: string, method: string, body: Row, query: URLSearchParams) {
  if (path === 'api-keys' && method === 'GET')
    return { body: keys.map((row) => without(row, 'expires_at', 'allowed_ips', 'last_used_ip')) };
  if (path === '/api-keys') {
    if (method === 'POST')
      return unknownField(body, newKeyFields) || { status: 201, body: issue(body) };
    const status = query.get('status') ?? 'active';
    return list(
      keys
        .filter((row) => status === 'all' || (statusOf(row) === 'active') === (status === 'active'))
        .map(rootKey),
    );
  }
  if (!path.startsWith('/api-keys/')) return;
  const [, , one, action] = path.split('/');
  const key = keys.find((row) => row.id === one);
  const reading = method === 'GET';
  if (!key || (!reading && statusOf(key) !== 'active')) return missing('API key');
  if (action === 'usage')
    return {
      body: {
        object: 'api_key_usage',
        api_key_id: key.id,
        name: key.name,
        expires_at: key.expires_at,
        last_used_at: key.last_used_at,
        last_used_ip: key.last_used_ip,
        days: 30,
        requests: 1240,
        errors: 3,
        sends: 1240,
        by_endpoint: [{ method: 'POST', endpoint: '/emails', requests: 1240, errors: 3 }],
        last_error: {
          log_id: id('751'),
          created_at: ago(day),
          method: 'POST',
          endpoint: '/v1/emails',
          status: 422,
          name: 'validation_error',
          message: 'The `to` field is required.',
        },
      },
    };
  if (action === 'rotate') {
    if (key.replaced_by)
      return failure(409, 'api_key_already_rotated', 'This API key was already rotated.');
    const created = issue(key);
    key.replaced_by = created.id;
    key.expires_at = ago(body.overlap === '0s' ? 0 : -day);
    return {
      status: 201,
      body: { ...created, previous: { id: key.id, expires_at: key.expires_at } },
    };
  }
  if (method === 'PATCH') {
    const refused = unknownField(body, changedKeyFields);
    if (refused) return refused;
    Object.assign(key, body);
  }
  if (method === 'DELETE') key.revoked_at = new Date().toISOString();
  return { body: rootKey(key) };
}

function invitations(path: string, method: string) {
  if (path === 'team/invites' && method === 'GET') return { body: invites };
  if (path === 'team' && people.length) return { body: people };
  if (!path.startsWith('/invitations/')) return;
  const [, , one, action] = path.split('/');
  const invite = invites.find((row) => row.id === one);
  if (!invite) return missing('Invitation');
  if (method === 'DELETE') {
    invites = invites.filter((row) => row !== invite);
    return { body: { object: 'invitation', id: one, deleted: true } };
  }
  if (action !== 'resend') return;
  invite.id = randomUUID();
  return {
    status: 201,
    body: {
      object: 'invitation',
      ...invite,
      accept_url: `https://flare.example.test/invite?token=${invite.id}`,
      email_sent: true,
    },
  };
}

function audit(path: string, query: URLSearchParams): SettingsAnswer | undefined {
  if (path !== '/audit-logs' && path !== '/audit-logs/export') return;
  const action = query.get('action')?.replace('*', '') ?? '';
  const [actor, from, to] = [query.get('actor_id'), query.get('from'), query.get('to')];
  const found = changes.filter(
    (row) =>
      row.action.startsWith(action) &&
      (!actor || row.actor.id === actor) &&
      (!from || row.created_at >= from) &&
      (!to || row.created_at < to),
  );
  if (path.endsWith('/export'))
    return {
      csv: true,
      body: ['created_at,action', ...found.map((row) => `${row.created_at},${row.action}`)].join(
        '\n',
      ),
    };
  const start = found.findIndex((row) => row.id === query.get('after')) + 1;
  const end = start + Number(query.get('limit') ?? 20);
  return list(found.slice(start, end), end < found.length);
}

export function settingsFixture(
  path: string,
  method: string,
  body: Row,
  query: URLSearchParams,
  user: Person,
  recovery: Set<string>,
): SettingsAnswer | undefined {
  if (path === '/fixtures/settings') {
    fill();
    return { body: { ready: true } };
  }
  return (
    account(path, method, body, user, recovery) ??
    signedIn(path, method) ??
    apiKeys(path, method, body, query) ??
    invitations(path, method) ??
    audit(path, query) ??
    environmentsFixture(path, method, body)
  );
}

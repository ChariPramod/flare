import { readFileSync } from 'node:fs';
import { fixtureUrl } from './origins.js';

type Row = Record<string, unknown>;
type Answer = { body: unknown; status?: number };

const organization = { id: '00000000-0000-4000-8000-000000000001', name: 'Browser test workspace' };
const development = '00000000-0000-4000-8000-000000000002';
const production = '00000000-0000-4000-8000-000000000003';
export const usedInvitation = 'used-invitation';

export const writableSettings = {
  default_from: null as string | null,
  default_reply_to: null as string | null,
  log_bodies: true,
  log_retention_days: null as number | null,
};
export const settingsFacts = {
  organization,
  environment: { id: development, name: 'Development', production: false },
  api: {
    url: fixtureUrl,
    region: 'local',
    requests_per_second: 10,
    burst: 20,
    max_request_bytes: 40 * 1024 * 1024,
    max_email_bytes: 25 * 1024 * 1024,
    max_attachment_bytes: 10 * 1024 * 1024,
    log_retention_days: 30,
  },
  smtp: {
    host: 'smtp.example.test',
    port: 587,
    tls: 'starttls',
    username: 'flare',
    max_recipients: 50,
    max_message_bytes: 25 * 1024 * 1024,
  },
};

let shown = 'Development';
export function resetEnvironments() {
  shown = 'Development';
}

const environments = () => [
  {
    id: development,
    name: shown,
    production: false,
    ...writableSettings,
    delivery_mode: 'redirect',
    redirect_to: 'qa@example.test',
    store_content: true,
    content_retention_days: null,
    verified_domains: 1,
    active_api_keys: 3,
    counts: {
      domains: 1,
      verified_domains: 1,
      api_keys: 3,
      webhooks: 2,
      templates: 4,
      contacts: 12,
      workflows: 1,
    },
  },
  {
    id: production,
    name: 'Production',
    production: true,
    ...writableSettings,
    default_from: 'Acme <hello@example.test>',
    delivery_mode: 'live',
    redirect_to: null,
    store_content: true,
    content_retention_days: 30,
    verified_domains: 2,
    active_api_keys: 0,
    counts: {
      domains: 3,
      verified_domains: 2,
      api_keys: 0,
      webhooks: 2,
      templates: 4,
      contacts: 0,
      workflows: 1,
    },
  },
];

const comparison = () => ({
  environments: environments().map(({ id, name, production: real }) => ({
    id,
    name,
    production: real,
  })),
  data: [
    {
      kind: 'domain',
      name: 'example.test',
      in: {
        [development]: { id: development, status: 'verified' },
        [production]: { id: production, status: 'verified' },
      },
    },
    {
      kind: 'webhook',
      name: 'https://qa.example.test/hooks',
      in: { [development]: { id: development, status: 'enabled' } },
    },
  ],
});

const reference = () =>
  JSON.parse(readFileSync('crates/flare-server/src/openapi.json', 'utf8')) as unknown;

export function environmentsFixture(path: string, method: string, body: Row): Answer | undefined {
  if (path === '/openapi.json') return { body: reference() };
  if (path === 'environments') return { body: environments() };
  if (path === 'environments/comparison') return { body: comparison() };
  if (path === `environments/${development}` && method === 'PATCH') {
    if (/^production$/i.test(String(body.name)))
      return {
        status: 409,
        body: {
          statusCode: 409,
          name: 'environment_exists',
          message: 'Another environment is already called Production.',
        },
      };
    shown = String(body.name);
    return { body: { id: development, name: shown, production: false } };
  }
  if (path === 'auth/invitation' && body.token === usedInvitation)
    return { status: 404, body: { message: 'Invitation not found' } };
  if (path === 'auth/invitation')
    return {
      body: {
        organization: organization.name,
        email: 'ana@example.test',
        role: 'developer',
        expires_at: new Date(Date.now() + 5 * 86_400_000).toISOString(),
        has_account: false,
      },
    };
}

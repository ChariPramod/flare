import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { parseEnv } from 'node:util';
import {
  preflight,
  publicHostname,
  validateStagingEnv,
  validateNamedStagingTransports,
} from '../../scripts/staging/preflight.mjs';

const fixturePublicKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .publicKey.export({ type: 'spki', format: 'pem' })
  .toString();
const postalInstance = {
  id: 'staging-postal',
  kind: 'postal',
  server_id: 'staging-server',
  pool_id: 'transactional',
  credential_version: 'v1',
  url: 'http://postal:5000',
  api_key_env: 'POSTAL_API_KEY',
  webhook_public_key_env: 'STAGING_POSTAL_PUBLIC_KEY',
};
function environment(): Record<string, string> {
  const env = parseEnv(readFileSync('.env.example', 'utf8')) as Record<string, string>;
  for (const [index, field] of [
    'POSTGRES_PASSWORD',
    'JWT_SECRET',
    'FLARE_ENCRYPTION_KEY',
    'S3_SECRET_KEY',
    'POSTAL_DB_PASSWORD',
    'SEED_OWNER_PASSWORD',
    'SEED_API_KEY',
    'METRICS_TOKEN',
  ].entries())
    env[field] = String(index).padStart(32, 'k');
  return {
    ...env,
    NODE_ENV: 'production',
    FLARE_OPERATOR_USER_IDS: '00000000-0000-4000-8000-000000000010',
    MAIL_SANDBOX: 'false',
    MAIL_TRANSPORTS: JSON.stringify([postalInstance]),
    STAGING_POSTAL_PUBLIC_KEY: fixturePublicKey,
    SEED_API_KEY: `fl_${'k'.repeat(40)}`,
    FLARE_ENCRYPTION_KEY: Buffer.alloc(32, 17).toString('base64'),
    DATABASE_URL: `postgres://flare:${env.POSTGRES_PASSWORD}@postgres:5432/flare`,
    STAGING_DASHBOARD_HOST: 'flare.staging.pareto.dev',
    STAGING_API_HOST: 'api.staging.pareto.dev',
    STAGING_TRACKING_HOST: 'track.notify.staging.pareto.dev',
    STAGING_ACME_EMAIL: 'ops@pareto.dev',
    WEB_ORIGIN: 'https://flare.staging.pareto.dev',
    PUBLIC_API_URL: 'https://api.staging.pareto.dev',
    TRACKING_URL: 'https://api.staging.pareto.dev',
    TRUST_PROXY: '172.30.250.10,172.30.250.11',
    FLARE_FORWARD_CLIENT_IP: 'true',
    POSTAL_API_KEY: 'fixture-provider-key',
    MAIL_HELO_NAME: 'mail.staging.pareto.dev',
    POSTAL_HOSTNAME: 'postal.staging.pareto.dev',
    POSTAL_SPF_HOST: 'spf.staging.pareto.dev',
    POSTAL_RETURN_PATH: 'rp.staging.pareto.dev',
    SEED_DOMAIN: 'notify.staging.pareto.dev',
    SEED_OWNER_EMAIL: 'owner@pareto.dev',
  };
}

describe('staging offline preflight', () => {
  it('rejects local, placeholder, injected or ambiguous hostnames', () => {
    for (const hostname of [
      'localhost',
      '127.0.0.1',
      'dash.example.com',
      'dash.local',
      'dash.test',
      'good.dev/path',
      'good.dev\nrespond 200',
      '*.pareto.dev',
    ])
      expect(publicHostname(hostname)).toBe(false);
    expect(publicHostname('flare.staging.pareto.dev')).toBe(true);
  });
  it('validates deployment origins, secrets, proxy boundaries and required provider settings without echoing values', () => {
    expect(validateStagingEnv(environment())).toEqual([]);
    const bad = {
      ...environment(),
      JWT_SECRET: 'sensitive-short-value',
      TRUST_PROXY: '0.0.0.0/0',
      PUBLIC_API_URL: 'https://api.other.dev',
      POSTAL_API_KEY: '',
    };
    const report = validateStagingEnv(bad);
    expect(report.map((issue: { code: string }) => issue.code)).toEqual(
      expect.arrayContaining([
        'strong-secret-required',
        'proxy-address-mismatch',
        'public-url-mismatch',
        'named-credential-reference-unavailable',
      ]),
    );
    expect(JSON.stringify(report)).not.toContain('sensitive-short-value');
  });
  it('accepts an explicit Vercel dashboard with independent signing', () => {
    const env = {
      ...environment(),
      STAGING_WEB_MODE: 'vercel',
      TRUST_PROXY: '172.30.250.10',
      FLARE_FORWARD_CLIENT_IP: 'false',
      FLARE_DASHBOARD_PROXY_SECRET: `fdp_${Buffer.alloc(32, 42).toString('base64')}`,
    };
    expect(validateStagingEnv(env)).toEqual([]);
    for (const key of ['', 'not-a-private-signing-key', `fdp_${'x'.repeat(43)}=`]) {
      expect(validateStagingEnv({ ...env, FLARE_DASHBOARD_PROXY_SECRET: key })).toContainEqual({
        code: 'dashboard-proxy-key-required',
        field: 'FLARE_DASHBOARD_PROXY_SECRET',
      });
    }
    for (const change of [
      { JWT_SECRET: env.FLARE_DASHBOARD_PROXY_SECRET },
      { FLARE_ENCRYPTION_KEY: env.FLARE_DASHBOARD_PROXY_SECRET.slice(4) },
      { METRICS_TOKEN: '*'.repeat(32) },
      {
        MAIL_TRANSPORTS: JSON.stringify([{ ...postalInstance, api_key_env: 'CREDENTIAL_VALUE' }]),
        CREDENTIAL_VALUE: env.FLARE_DASHBOARD_PROXY_SECRET.slice(4),
      },
    ]) {
      expect(validateStagingEnv({ ...env, ...change })).toContainEqual({
        code: 'independent-dashboard-key-required',
        field: 'FLARE_DASHBOARD_PROXY_SECRET',
      });
    }
    for (const [change, code, field] of [
      [{ STAGING_WEB_MODE: 'preview' }, 'web-mode-invalid', 'STAGING_WEB_MODE'],
      [{ TRUST_PROXY: '172.30.250.10,172.30.250.11' }, 'proxy-address-mismatch', 'TRUST_PROXY'],
      [{ TRUST_PROXY: '0.0.0.0/0' }, 'proxy-address-mismatch', 'TRUST_PROXY'],
      [
        { FLARE_FORWARD_CLIENT_IP: 'true' },
        'legacy-forwarding-forbidden',
        'FLARE_FORWARD_CLIENT_IP',
      ],
      [{ WEB_ORIGIN: 'https://*.vercel.app' }, 'public-url-mismatch', 'WEB_ORIGIN'],
    ] as const) {
      expect(validateStagingEnv({ ...env, ...change })).toContainEqual({ code, field });
    }
    expect(
      JSON.stringify(validateStagingEnv({ ...env, JWT_SECRET: env.FLARE_DASHBOARD_PROXY_SECRET })),
    ).not.toContain(env.FLARE_DASHBOARD_PROXY_SECRET);
  });
  it('requires a named transport and a complete OIDC configuration', () => {
    const result = validateStagingEnv({
      ...environment(),
      MAIL_TRANSPORTS: '',
      OIDC_ISSUER: 'http://issuer.local',
    });
    expect(result.map((issue: { code: string }) => issue.code)).toEqual(
      expect.arrayContaining([
        'named-transports-required',
        'oidc-setting-required',
        'https-required',
      ]),
    );
  });
  it('rejects sandbox mode and missing operator authority for staging', () => {
    expect(validateStagingEnv({ ...environment(), MAIL_SANDBOX: 'true' })).toContainEqual({
      code: 'sandbox-config-forbidden',
      field: 'MAIL_SANDBOX',
    });
    expect(
      validateStagingEnv({ ...environment(), MAIL_DEFAULT_DELIVERY_MODE: 'capture' }),
    ).toContainEqual({ code: 'live-delivery-required', field: 'MAIL_DEFAULT_DELIVERY_MODE' });
    for (const value of ['', 'owner', '00000000-0000-4000-8000-000000000010,not-a-uuid'])
      expect(
        validateStagingEnv({ ...environment(), FLARE_OPERATOR_USER_IDS: value }),
      ).toContainEqual({ code: 'operator-allowlist-required', field: 'FLARE_OPERATOR_USER_IDS' });
    expect(
      validateStagingEnv({
        ...environment(),
        FLARE_OPERATOR_USER_IDS:
          '00000000-0000-4000-8000-000000000010, 00000000-0000-4000-8000-000000000011',
      }),
    ).toEqual([]);
    expect(
      validateNamedStagingTransports({ ...environment(), MAIL_TRANSPORTS: '' }),
    ).toContainEqual({ code: 'named-transports-required', field: 'MAIL_TRANSPORTS' });
  });
  it('validates named transport references without leaking configuration or credentials', () => {
    const env = environment();
    expect(validateNamedStagingTransports(env)).toEqual([]);
    expect(
      validateNamedStagingTransports({
        ...env,
        MAIL_TRANSPORTS: JSON.stringify([{ ...postalInstance, id: 'postal' }]),
      }),
    ).toContainEqual({ code: 'named-instance-reserved', field: 'MAIL_TRANSPORTS' });
    for (const instance of [
      { ...postalInstance, password: 'private-marker-do-not-output' },
      { ...postalInstance, api_key_env: 'private-marker-do-not-output' },
      { ...postalInstance, api_key_env: 'UNAVAILABLE_KEY' },
      { ...postalInstance, url: 'https://user:private-marker-do-not-output@mail.pareto.dev' },
    ]) {
      const report = validateNamedStagingTransports({
        ...env,
        MAIL_TRANSPORTS: JSON.stringify([instance]),
      });
      expect(report.length).toBeGreaterThan(0);
      expect(JSON.stringify(report)).not.toContain('private-marker-do-not-output');
      expect(report.every((issue: { field: string }) => issue.field === 'MAIL_TRANSPORTS')).toBe(
        true,
      );
    }
    expect(validateNamedStagingTransports({ ...env, MAIL_TRANSPORTS: '{broken' })).toContainEqual({
      code: 'named-transports-invalid',
      field: 'MAIL_TRANSPORTS',
    });
    expect(
      validateNamedStagingTransports({
        ...env,
        MAIL_TRANSPORTS: JSON.stringify([postalInstance, postalInstance]),
      }),
    ).toContainEqual({ code: 'named-instance-duplicate', field: 'MAIL_TRANSPORTS' });
    expect(
      validateNamedStagingTransports({ ...env, STAGING_POSTAL_PUBLIC_KEY: 'not a PEM' }),
    ).toContainEqual({ code: 'named-postal-public-key-invalid', field: 'MAIL_TRANSPORTS' });
  });
  it('validates named SES topics and SMTP capability without contacting providers', () => {
    const env = {
      ...environment(),
      NAMED_ACCESS: 'synthetic-access',
      NAMED_SECRET: 'synthetic-secret',
    };
    const ses = {
      id: 'ses-1',
      kind: 'ses',
      server_id: 'account-1',
      pool_id: 'transactional',
      credential_version: 'v1',
      region: 'us-east-1',
      configuration_set: 'staging',
      access_key_id_env: 'NAMED_ACCESS',
      secret_access_key_env: 'NAMED_SECRET',
      sns_topic_arn: 'arn:aws:sns:us-east-1:123456789012:staging',
    };
    const smtp = {
      id: 'smtp-1',
      kind: 'smtp',
      server_id: 'relay-1',
      pool_id: 'transactional',
      credential_version: 'v1',
      host: 'smtp.pareto.dev',
      port: 587,
      secure: false,
      delivery_tls_required: true,
      username_env: 'NAMED_ACCESS',
      password_env: 'NAMED_SECRET',
    };
    expect(
      validateNamedStagingTransports({ ...env, MAIL_TRANSPORTS: JSON.stringify([ses, smtp]) }),
    ).toEqual([]);
    const issues = validateNamedStagingTransports({
      ...env,
      MAIL_TRANSPORTS: JSON.stringify([
        ses,
        { ...ses, id: 'ses-2' },
        { ...smtp, host: 'mailpit', delivery_tls_required: false, password_env: undefined },
      ]),
    });
    expect(issues.map((issue: { code: string }) => issue.code)).toEqual(
      expect.arrayContaining([
        'named-sns-topic-duplicate',
        'named-smtp-provider-required',
        'named-smtp-tls-guarantee-required',
        'named-smtp-auth-pair-required',
      ]),
    );
  });
  it('accepts the direct transport and asks nothing about Postal without the bundled server', () => {
    const direct = {
      id: 'direct-1',
      kind: 'direct',
      server_id: 'host-1',
      pool_id: 'transactional',
      credential_version: 'v1',
      helo_name: 'mail.staging.pareto.dev',
      source_ips: ['8.8.8.8'],
    };
    const env = {
      ...environment(),
      POSTAL_DB_PASSWORD: '',
      POSTAL_HOSTNAME: '',
      POSTAL_SPF_HOST: '',
      POSTAL_RETURN_PATH: '',
      MAIL_TRANSPORTS: JSON.stringify([direct]),
    };
    expect(validateStagingEnv(env)).toEqual([]);
    for (const change of [{ helo_name: 'localhost' }, { source_ips: [] }, { source_ips: ['x'] }])
      expect(
        validateNamedStagingTransports({
          ...env,
          MAIL_TRANSPORTS: JSON.stringify([{ ...direct, ...change }]),
        }),
      ).toContainEqual({ code: 'named-direct-settings-invalid', field: 'MAIL_TRANSPORTS' });
  });
  it('rejects seed keys that would prevent owner and tenant bootstrap', () => {
    for (const key of ['k'.repeat(64), `fl_${'k'.repeat(36)}`]) {
      expect(validateStagingEnv({ ...environment(), SEED_API_KEY: key })).toContainEqual({
        code: 'seed-key-format-invalid',
        field: 'SEED_API_KEY',
      });
    }
    expect(validateStagingEnv({ ...environment(), SEED_API_KEY: `fl_${'k'.repeat(37)}` })).toEqual(
      [],
    );
  });
  it('checks the SMTP certificate, private files and matching PostgreSQL/Postal credentials entirely offline', () => {
    const root = mkdtempSync(join(tmpdir(), 'flare-staging-preflight-'));
    try {
      mkdirSync(join(root, 'ops/certs'), { recursive: true });
      mkdirSync(join(root, 'ops/postal/config'), { recursive: true });
      const env = environment();
      const writeEnv = () =>
        writeFileSync(
          join(root, '.env'),
          Object.entries(env)
            .map(([k, v]) => `${k}='${v}'`)
            .join('\n'),
          { mode: 0o600 },
        );
      writeEnv();
      const openssl = (args: string[]) =>
        execFileSync('openssl', args, { cwd: root, stdio: 'pipe' });
      openssl([
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        'ca.key',
        '-out',
        'ca.pem',
        '-days',
        '30',
        '-subj',
        '/CN=Staging Fixture CA',
        '-addext',
        'basicConstraints=critical,CA:TRUE',
      ]);
      openssl([
        'req',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        'ops/certs/relay.key',
        '-out',
        'relay.csr',
        '-subj',
        '/CN=mail.staging.pareto.dev',
      ]);
      writeFileSync(
        join(root, 'relay.ext'),
        'subjectAltName=DNS:mail.staging.pareto.dev\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n',
      );
      openssl([
        'x509',
        '-req',
        '-in',
        'relay.csr',
        '-CA',
        'ca.pem',
        '-CAkey',
        'ca.key',
        '-CAcreateserial',
        '-out',
        'ops/certs/relay.crt',
        '-days',
        '20',
        '-extfile',
        'relay.ext',
      ]);
      chmodSync(join(root, 'ops/certs/relay.key'), 0o600);
      const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      writeFileSync(
        join(root, 'ops/postal/config/signing.key'),
        privateKey.export({ type: 'pkcs1', format: 'pem' }),
        { mode: 0o600 },
      );
      writeFileSync(
        join(root, 'ops/postal/config/postal.yml'),
        JSON.stringify({
          postal: {
            smtp_hostname: env.POSTAL_HOSTNAME,
            allowed_request_destinations: ['flare-server'],
          },
          main_db: { password: env.POSTAL_DB_PASSWORD },
          message_db: { password: env.POSTAL_DB_PASSWORD },
          dns: {
            mx_records: [env.POSTAL_HOSTNAME],
            spf_include: env.POSTAL_SPF_HOST,
            return_path_domain: env.POSTAL_RETURN_PATH,
          },
        }),
        { mode: 0o600 },
      );
      expect(preflight(root).issues).toContainEqual({
        code: 'named-postal-key-mismatch',
        field: 'MAIL_TRANSPORTS',
      });
      env.STAGING_POSTAL_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' }).toString();
      writeEnv();
      expect(preflight(root)).toMatchObject({ ok: true, issues: [] });
      env.MAIL_TRANSPORTS = JSON.stringify([
        { ...postalInstance, url: 'https://postal.pareto.dev' },
      ]);
      env.STAGING_POSTAL_PUBLIC_KEY = fixturePublicKey;
      writeEnv();
      expect(preflight(root)).toMatchObject({ ok: true, issues: [] });
      chmodSync(join(root, '.env'), 0o644);
      expect(preflight(root).issues).toContainEqual({
        code: 'private-permissions-required',
        field: '.env',
      });
      env.MAIL_RECEIVING_HOST = 'mx.staging.pareto.dev';
      writeEnv();
      expect(preflight(root).issues).toContainEqual({
        code: 'smtp-certificate-name-mismatch',
        field: 'ops/certs/relay.crt',
      });
      writeFileSync(join(root, 'ops/certs/relay.crt'), 'invalid certificate');
      expect(preflight(root).issues).toContainEqual({
        code: 'certificate-invalid',
        field: 'ops/certs/relay.crt',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

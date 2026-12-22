import { readFileSync, lstatSync } from 'node:fs';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import { parse as parseYaml } from 'yaml';

export function publicHostname(value) {
  return (
    typeof value === 'string' &&
    value.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(value) &&
    !/(?:^|\.)(localhost|local|internal|test|invalid|example|example\.com|example\.net|example\.org)$/i.test(
      value,
    )
  );
}
const placeholder = (value) =>
  !value || /CHANGE_ME|REPLACE_ME|changeme|your[-_ ]|example\.(com|net|org)|localhost/i.test(value);

const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;
const reference = /^[A-Z][A-Z0-9_]{0,127}$/;
const common = ['id', 'kind', 'server_id', 'pool_id', 'credential_version'];
const shapes = {
  postal: ['url', 'api_key_env', 'webhook_public_key_env'],
  ses: [
    'region',
    'configuration_set',
    'access_key_id_env',
    'secret_access_key_env',
    'session_token_env',
    'sns_topic_arn',
  ],
  smtp: ['host', 'port', 'secure', 'delivery_tls_required', 'username_env', 'password_env'],
  direct: ['helo_name', 'source_ips'],
};
const credentials = {
  postal: ['api_key_env', 'webhook_public_key_env'],
  ses: ['access_key_id_env', 'secret_access_key_env'],
  smtp: [],
  direct: [],
};

function postalIssues(instance, env) {
  const issues = [];
  try {
    const url = new URL(instance.url);
    const allowed =
      (url.protocol === 'https:' && publicHostname(url.hostname)) ||
      (url.protocol === 'http:' && url.hostname === 'postal');
    if (!allowed || url.username || url.password || url.search || url.hash) throw new Error();
  } catch {
    issues.push('named-postal-endpoint-invalid');
  }
  try {
    const key = env[instance.webhook_public_key_env];
    if (/PRIVATE KEY/.test(key) || createPublicKey(key).asymmetricKeyType !== 'rsa')
      throw new Error();
  } catch {
    issues.push('named-postal-public-key-invalid');
  }
  return issues;
}

function sesIssues(instance) {
  const topic = String(instance.sns_topic_arn ?? '');
  const valid =
    /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(instance.region ?? '') &&
    identifier.test(instance.configuration_set ?? '') &&
    /^arn:aws(?:-us-gov|-cn)?:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]+$/.test(topic) &&
    topic.split(':')[3] === instance.region;
  return valid ? [] : ['named-ses-settings-invalid'];
}

function smtpIssues(instance) {
  const issues = [];
  if (
    !publicHostname(instance.host) ||
    ![465, 587, 2525].includes(instance.port) ||
    typeof instance.secure !== 'boolean'
  )
    issues.push('named-smtp-provider-required');
  if (instance.delivery_tls_required !== true) issues.push('named-smtp-tls-guarantee-required');
  if (Boolean(instance.username_env) !== Boolean(instance.password_env))
    issues.push('named-smtp-auth-pair-required');
  return issues;
}

function directIssues(instance) {
  const addresses = Array.isArray(instance.source_ips) ? instance.source_ips : [];
  const valid =
    publicHostname(instance.helo_name) &&
    addresses.length > 0 &&
    addresses.every((address) => typeof address === 'string' && isIP(address));
  return valid ? [] : ['named-direct-settings-invalid'];
}

const checks = { postal: postalIssues, ses: sesIssues, smtp: smtpIssues, direct: directIssues };

function instancesOf(env) {
  try {
    if (env.MAIL_TRANSPORTS.length > 131072) return undefined;
    const instances = JSON.parse(env.MAIL_TRANSPORTS);
    return Array.isArray(instances) && instances.length > 0 && instances.length <= 100
      ? instances
      : undefined;
  } catch {
    return undefined;
  }
}

export function validateNamedStagingTransports(env) {
  const issues = [];
  const fail = (code) => issues.push({ code, field: 'MAIL_TRANSPORTS' });
  if (!env.MAIL_TRANSPORTS) {
    fail('named-transports-required');
    return issues;
  }
  const instances = instancesOf(env);
  if (!instances) {
    fail('named-transports-invalid');
    return issues;
  }
  const ids = new Set();
  const topics = new Set();
  for (const instance of instances) {
    const fields = Object.hasOwn(shapes, instance?.kind ?? '')
      ? [...common, ...shapes[instance.kind]]
      : undefined;
    if (
      !fields ||
      Object.keys(instance).some((key) => !fields.includes(key)) ||
      ['id', 'server_id', 'pool_id', 'credential_version'].some(
        (field) => typeof instance[field] !== 'string' || !identifier.test(instance[field]),
      )
    ) {
      fail('named-transports-invalid');
      continue;
    }
    if (['postal', 'ses', 'smtp'].includes(instance.id)) fail('named-instance-reserved');
    if (ids.has(instance.id)) fail('named-instance-duplicate');
    ids.add(instance.id);
    const references = new Set([
      ...credentials[instance.kind],
      ...Object.keys(instance).filter((field) => field.endsWith('_env')),
    ]);
    for (const field of references) {
      const name = instance[field];
      if (typeof name !== 'string' || !reference.test(name))
        fail('named-credential-reference-invalid');
      else if (typeof env[name] !== 'string' || placeholder(env[name]))
        fail('named-credential-reference-unavailable');
    }
    checks[instance.kind](instance, env).forEach(fail);
    if (instance.kind === 'ses') {
      if (topics.has(instance.sns_topic_arn)) fail('named-sns-topic-duplicate');
      topics.add(instance.sns_topic_arn);
    }
  }
  return issues;
}

const isBundledPostal = (instance) => {
  try {
    return instance.kind === 'postal' && new URL(instance.url).hostname === 'postal';
  } catch {
    return false;
  }
};
const bundledPostal = (env) => (instancesOf(env) ?? []).filter(isBundledPostal);

function dashboardKeyIssue(env) {
  const secret = env.FLARE_DASHBOARD_PROXY_SECRET;
  const material = String(secret ?? '').slice(4);
  const bytes = Buffer.from(material, 'base64');
  if (!/^fdp_[A-Za-z0-9+/]{43}=$/.test(secret ?? '') || bytes.toString('base64') !== material)
    return 'dashboard-proxy-key-required';
  const references = (instancesOf(env) ?? []).flatMap((instance) =>
    Object.entries(instance ?? {})
      .filter(([field, name]) => field.endsWith('_env') && typeof name === 'string')
      .map(([, name]) => name),
  );
  const names = Object.keys(env).filter((key) => /(?:SECRET|PASSWORD|TOKEN|KEY)(?:_|$)/.test(key));
  const reused = [...names, ...references]
    .filter((name) => name !== 'FLARE_DASHBOARD_PROXY_SECRET')
    .map((name) => env[name])
    .some(
      (value) =>
        typeof value === 'string' &&
        (value === secret || value === material || Buffer.from(value).equals(bytes)),
    );
  return reused ? 'independent-dashboard-key-required' : undefined;
}

export function validateStagingEnv(env) {
  const issues = [];
  const fail = (code, field) => issues.push({ code, field });
  const webMode = env.STAGING_WEB_MODE || 'compose';
  if (!['compose', 'vercel'].includes(webMode)) fail('web-mode-invalid', 'STAGING_WEB_MODE');
  const splitWeb = webMode === 'vercel';
  const postal = bundledPostal(env).length > 0;
  if (env.NODE_ENV !== 'production') fail('production-required', 'NODE_ENV');
  const hostKeys = ['STAGING_DASHBOARD_HOST', 'STAGING_API_HOST', 'STAGING_TRACKING_HOST'];
  for (const field of hostKeys)
    if (!publicHostname(env[field])) fail('public-host-required', field);
  if (new Set(hostKeys.map((key) => env[key])).size !== hostKeys.length)
    fail('distinct-hosts-required', 'STAGING_HOSTS');
  if (
    !/^[^\s@]+@[^\s@]+$/.test(env.STAGING_ACME_EMAIL ?? '') ||
    placeholder(env.STAGING_ACME_EMAIL)
  )
    fail('contact-required', 'STAGING_ACME_EMAIL');
  for (const [field, expected] of Object.entries({
    WEB_ORIGIN: `https://${env.STAGING_DASHBOARD_HOST}`,
    PUBLIC_API_URL: `https://${env.STAGING_API_HOST}`,
    TRACKING_URL: `https://${env.STAGING_API_HOST}`,
  }))
    if (env[field] !== expected) fail('public-url-mismatch', field);
  const secrets = [
    'POSTGRES_PASSWORD',
    'JWT_SECRET',
    'FLARE_ENCRYPTION_KEY',
    'S3_SECRET_KEY',
    'SEED_OWNER_PASSWORD',
    'SEED_API_KEY',
    'METRICS_TOKEN',
    ...(postal ? ['POSTAL_DB_PASSWORD'] : []),
  ];
  for (const field of secrets)
    if (placeholder(env[field]) || env[field].length < 32) fail('strong-secret-required', field);
  if (!env.SEED_API_KEY?.startsWith('fl_') || env.SEED_API_KEY.length < 40)
    fail('seed-key-format-invalid', 'SEED_API_KEY');
  if (Buffer.from(env.FLARE_ENCRYPTION_KEY ?? '', 'base64').length !== 32)
    fail('key-format-invalid', 'FLARE_ENCRYPTION_KEY');
  if (new Set(secrets.map((key) => env[key])).size !== secrets.length)
    fail('independent-secrets-required', 'SECRETS');
  if (splitWeb || env.FLARE_DASHBOARD_PROXY_SECRET) {
    const issue = dashboardKeyIssue(env);
    if (issue) fail(issue, 'FLARE_DASHBOARD_PROXY_SECRET');
  }
  if (['true', '1'].includes(env.MAIL_SANDBOX)) fail('sandbox-config-forbidden', 'MAIL_SANDBOX');
  if (![undefined, '', 'live'].includes(env.MAIL_DEFAULT_DELIVERY_MODE))
    fail('live-delivery-required', 'MAIL_DEFAULT_DELIVERY_MODE');
  const operators = String(env.FLARE_OPERATOR_USER_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!operators.length || operators.some((id) => !uuid.test(id)))
    fail('operator-allowlist-required', 'FLARE_OPERATOR_USER_IDS');
  issues.push(...validateNamedStagingTransports(env));
  const oidc = ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'];
  if (oidc.some((field) => env[field])) {
    for (const field of oidc) if (placeholder(env[field])) fail('oidc-setting-required', field);
    if (!URL.canParse(env.OIDC_ISSUER) || new URL(env.OIDC_ISSUER).protocol !== 'https:')
      fail('https-required', 'OIDC_ISSUER');
  }
  const publicNames = [
    'MAIL_HELO_NAME',
    'SEED_DOMAIN',
    ...(env.MAIL_RECEIVING_HOST ? ['MAIL_RECEIVING_HOST'] : []),
    ...(postal ? ['POSTAL_HOSTNAME', 'POSTAL_SPF_HOST', 'POSTAL_RETURN_PATH'] : []),
  ];
  for (const field of publicNames)
    if (!publicHostname(env[field])) fail('public-host-required', field);
  if (!env.STAGING_TRACKING_HOST?.endsWith(`.${env.SEED_DOMAIN}`))
    fail('sender-tracking-host-mismatch', 'STAGING_TRACKING_HOST');
  if (
    placeholder(env.SEED_OWNER_EMAIL) ||
    /\.(local|test|invalid)$/.test(env.SEED_OWNER_EMAIL ?? '')
  )
    fail('operator-email-required', 'SEED_OWNER_EMAIL');
  for (const [field, host] of Object.entries({ DATABASE_URL: 'postgres', S3_ENDPOINT: 'minio' }))
    if (!URL.canParse(env[field]) || new URL(env[field]).hostname !== host)
      fail('compose-endpoint-required', field);
  if (
    URL.canParse(env.DATABASE_URL) &&
    decodeURIComponent(new URL(env.DATABASE_URL).password) !== env.POSTGRES_PASSWORD
  )
    fail('database-secret-mismatch', 'DATABASE_URL');
  if (env.TRUST_PROXY !== (splitWeb ? '172.30.250.10' : '172.30.250.10,172.30.250.11'))
    fail('proxy-address-mismatch', 'TRUST_PROXY');
  if (env.FLARE_FORWARD_CLIENT_IP !== (splitWeb ? 'false' : 'true'))
    fail(
      splitWeb ? 'legacy-forwarding-forbidden' : 'client-ip-forwarding-required',
      'FLARE_FORWARD_CLIENT_IP',
    );
  if (env.STAGING_SUBNET && env.STAGING_SUBNET !== '172.30.250.0/24')
    fail('review-subnet-required', 'STAGING_SUBNET');
  if (env.STAGING_PROXY_IP && env.STAGING_PROXY_IP !== '172.30.250.10')
    fail('review-proxy-required', 'STAGING_PROXY_IP');
  if (env.SMTP_TLS_CERT !== '/app/ops/certs/relay.crt')
    fail('mounted-path-required', 'SMTP_TLS_CERT');
  if (env.SMTP_TLS_KEY !== '/app/ops/certs/relay.key')
    fail('mounted-path-required', 'SMTP_TLS_KEY');
  return issues;
}

const publicPart = (key) => key.export({ format: 'der', type: 'spki' });

function certificateIssues(certificate, key, env) {
  const issues = [];
  try {
    const cert = new X509Certificate(certificate);
    const names = [env.MAIL_HELO_NAME, env.MAIL_RECEIVING_HOST].filter(Boolean);
    if (names.some((name) => !cert.checkHost(name, { subject: 'never' })))
      issues.push(['smtp-certificate-name-mismatch', 'ops/certs/relay.crt']);
    if (cert.checkHost('localhost') || cert.subject === cert.issuer)
      issues.push(['development-certificate-forbidden', 'ops/certs/relay.crt']);
    if (
      Date.parse(cert.validFrom) > Date.now() ||
      Date.parse(cert.validTo) < Date.now() + 7 * 86400000
    )
      issues.push(['certificate-validity-insufficient', 'ops/certs/relay.crt']);
    if (!publicPart(cert.publicKey).equals(publicPart(createPublicKey(createPrivateKey(key)))))
      issues.push(['certificate-key-mismatch', 'ops/certs/relay.key']);
  } catch {
    issues.push(['certificate-invalid', 'ops/certs/relay.crt']);
  }
  return issues;
}

function postalConfigIssues(source, env) {
  const issues = [];
  try {
    const config = parseYaml(source);
    if (!config.postal?.allowed_request_destinations?.includes('flare-server'))
      issues.push(['postal-callback-not-allowed', 'postal.yml']);
    if (
      config.main_db?.password !== env.POSTAL_DB_PASSWORD ||
      config.message_db?.password !== env.POSTAL_DB_PASSWORD
    )
      issues.push(['postal-secret-mismatch', 'postal.yml']);
    if (config.postal?.smtp_hostname !== env.POSTAL_HOSTNAME)
      issues.push(['postal-host-mismatch', 'postal.yml']);
    if (
      !config.dns?.mx_records?.includes(env.POSTAL_HOSTNAME) ||
      config.dns?.spf_include !== env.POSTAL_SPF_HOST ||
      config.dns?.return_path_domain !== env.POSTAL_RETURN_PATH
    )
      issues.push(['postal-dns-config-mismatch', 'postal.yml']);
  } catch {
    issues.push(['postal-config-invalid', 'postal.yml']);
  }
  return issues;
}

function postalKeyIssues(signingKey, env) {
  try {
    const signing = publicPart(createPublicKey(createPrivateKey(signingKey)));
    const matches = bundledPostal(env).every((instance) =>
      signing.equals(publicPart(createPublicKey(env[instance.webhook_public_key_env]))),
    );
    return matches ? [] : [['named-postal-key-mismatch', 'MAIL_TRANSPORTS']];
  } catch {
    return [['postal-key-invalid', 'ops/postal/config/signing.key']];
  }
}

export function preflight(root) {
  const issues = [];
  const fail = (code, field) => issues.push({ code, field });
  const report = (found) => found.forEach(([code, field]) => fail(code, field));
  const read = (file, privateFile = false) => {
    try {
      const path = resolve(root, file);
      const stat = lstatSync(path);
      if (!stat.isFile()) {
        fail('regular-file-required', file);
        return undefined;
      }
      if (privateFile && stat.mode & 0o077) fail('private-permissions-required', file);
      return readFileSync(path, 'utf8');
    } catch {
      fail('file-unreadable', file);
      return undefined;
    }
  };
  const source = read('.env', true);
  const env = source ? parseEnv(source) : {};
  if (source) {
    issues.push(...validateStagingEnv(env));
    const names = source
      .split('\n')
      .map((line) => line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/)?.[1])
      .filter(Boolean);
    if (new Set(names).size !== names.length) fail('duplicate-env-keys', '.env');
    if (/\$(?:\{|[A-Za-z_])/.test(source)) fail('env-interpolation-forbidden', '.env');
  }
  const certificate = read('ops/certs/relay.crt');
  const key = read('ops/certs/relay.key', true);
  if (certificate && key) report(certificateIssues(certificate, key, env));
  if (bundledPostal(env).length) {
    const postalConfig = read('ops/postal/config/postal.yml', true);
    const postalKey = read('ops/postal/config/signing.key', true);
    if (postalConfig) report(postalConfigIssues(postalConfig, env));
    if (postalKey) report(postalKeyIssues(postalKey, env));
  }
  return {
    ok: issues.length === 0,
    issues,
    externalChecks: [
      'public-dns',
      'acme-issuance',
      'smtp-certificate-trust',
      'provider-authentication-delivery',
      'operator-identity-mfa-and-live-session',
      'organization-approval-and-route-bindings',
      'physical-provider-pool-isolation',
      'fresh-domain-transport-readiness',
      'oidc-if-enabled',
      'off-host-backup-restore',
    ],
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--root')) {
    console.error('Usage: node scripts/staging/preflight.mjs [--root deployment-directory]');
    process.exitCode = 1;
  } else {
    const result = preflight(resolve(args[1] || process.cwd()));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 1;
  }
}

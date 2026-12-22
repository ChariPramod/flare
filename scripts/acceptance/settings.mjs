const [mailpit, fixtures, dns] = process.argv.slice(2);
const [host, port] = mailpit.split(':');
const relay = (id, pool) => ({
  id,
  kind: 'smtp',
  server_id: 'acceptance',
  pool_id: pool,
  credential_version: 'v1',
  host,
  port: Number(port),
  secure: false,
  delivery_tls_required: false,
});

const settings = {
  MAIL_TRANSPORTS: `'${JSON.stringify([relay('codes', 'codes'), relay('news', 'news')])}'`,
  MAIL_RECEIVING_HOST: 'mx.acceptance.test',
  WEBHOOK_ALLOWED_ORIGINS: `http://localhost:${fixtures}`,
  DOMAIN_DNS_SERVERS: `127.0.0.1:${dns}`,
  OIDC_ISSUER: `http://localhost:${fixtures}`,
  OIDC_CLIENT_ID: 'flare-acceptance',
  OIDC_CLIENT_SECRET: 'flare-acceptance',
  API_RATE_LIMIT: 1000,
  API_RATE_BURST: 1000,
  API_RATE_MAX: 1000,
  AUTH_RATE_LIMIT: 100,
  AUTH_RATE_BURST: 100,
};
for (const [name, value] of Object.entries(settings)) console.log(`${name}=${value}`);

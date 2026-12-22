import assert from 'node:assert/strict';
import { domain, fixtures, flareServer, get, post, put, sql, until } from './stack.mjs';

export default async function theDomainIsVerifiedAndSendingApproved() {
  const { data } = await get('/domains?limit=100');
  const known = data.find(({ name }) => name === domain);
  const { id, records } = known
    ? await get(`/domains/${known.id}`)
    : await post('/domains', {
        name: domain,
        open_tracking: true,
        click_tracking: true,
        tracking_subdomain: 'links',
        capabilities: { sending: 'enabled', receiving: 'enabled' },
      });
  await put(`${fixtures}/dns`, []);
  assert.notEqual((await post(`/domains/${id}/verify`, {})).status, 'verified');
  await put(`${fixtures}/dns`, records);
  await until('the domain', async () => {
    await post(`/domains/${id}/verify`, {});
    return (await get(`/domains/${id}`)).status === 'verified';
  });
  const slug = sql('select slug from organizations order by created_at limit 1');
  const approve = `approve --org ${slug} --evidence "Acceptance against Mailpit"`;
  flareServer(
    `${approve} --transport codes --ip 8.8.8.8 --daily-limit 100000 --per-minute-limit 10000`,
  );
  flareServer(
    `${approve} --traffic marketing --transport news --ip 1.1.1.1 --daily-limit 100000 --per-minute-limit 10000`,
  );
}

import { ConflictException, NotFoundException } from '@nestjs/common';
import { toJson } from '@flare/db';
import type { Sql, Transaction } from '@flare/db';
import type { OperatorActor } from '@flare/mail';
import { createInvite, emailInvite } from './operator-invite.js';
import type { Invite } from './operator-invite.js';

function readOnly<T>(sql: Sql, work: (tx: Transaction) => Promise<T>) {
  return sql.begin('read only', async (tx) => {
    await tx`set local statement_timeout='10s'`;
    return work(tx);
  }) as Promise<T>;
}

async function orUnavailable<T>(tx: Transaction, work: (tx: Transaction) => Promise<T>) {
  try {
    return (await tx.savepoint(async (point) => {
      await point`set local statement_timeout='3s'`;
      return work(point);
    })) as T;
  } catch (error) {
    if ((error as { code?: string }).code === '57014') return null;
    throw error;
  }
}

const isOrganization = (tx: Transaction, orgId: string) => tx`o.id=${orgId}`;
const nameContains = (tx: Transaction, search: string) =>
  tx`(o.name ilike ${search} or o.slug ilike ${search})`;

function summaries(
  tx: Transaction,
  where: ReturnType<typeof isOrganization>,
  limit: number,
  offset: number,
) {
  return tx`
    select o.id,o.name,o.slug,o.created_at,p.state,p.suspension_reason,p.daily_limit,p.per_minute_limit,
      p.route_bindings ? 'transactional' as transactional_approved,
      p.marketing_enabled and p.route_bindings ? 'marketing' as marketing_approved,
      (select count(*)::int from domains d where d.org_id=o.id and d.status='verified' and d.deleted_at is null) as verified_domains,
      (select count(*)::int from memberships m where m.org_id=o.id) as members
    from organizations o join sending_policies p on p.org_id=o.id
    where ${where} order by lower(o.name),o.id limit ${limit} offset ${offset}`;
}

async function withUsage<T extends Record<string, unknown>>(tx: Transaction, rows: T[]) {
  if (!rows.length) return [];
  const ids = rows.map((row) => String(row.id));
  const sent = await orUnavailable(
    tx,
    (point) => point`
      select org_id,count(*)::int as month,count(*) filter(where consumed_at>now()-interval '24 hours')::int as day
      from sending_quota where org_id in ${point(ids)} and state='consumed' and consumed_at>now()-interval '30 days' group by org_id`,
  );
  const feedback = await orUnavailable(
    tx,
    (point) => point`
      select e.org_id,count(distinct (e.message_id,e.recipient)) filter(where e.type='bounced')::int as bounced,
        count(distinct (e.message_id,e.recipient)) filter(where e.type='complained')::int as complained
      from delivery_events e join messages m on m.id=e.message_id and m.org_id=e.org_id and not m.sandbox
      where e.org_id in ${point(ids)} and e.type in ('bounced','complained') and e.created_at>now()-interval '30 days' group by e.org_id`,
  );
  return rows.map((row) => {
    const number = (source: typeof sent, key: string) =>
      source && Number(source.find((item) => item.org_id === row.id)?.[key] ?? 0);
    const month = number(sent, 'month'),
      bounced = number(feedback, 'bounced'),
      complained = number(feedback, 'complained');
    const rate = (count: number | null) =>
      month === null || count === null ? null : month ? count / month : 0;
    return {
      ...row,
      recipients_24h: number(sent, 'day'),
      recipients_30d: month,
      bounced_30d: bounced,
      complained_30d: complained,
      bounce_rate: rate(bounced),
      complaint_rate: rate(complained),
    };
  });
}

export function listOrganizations(sql: Sql, input: { q: string; page: number; limit: number }) {
  return readOnly(sql, async (tx) => {
    const search = `%${input.q.trim().replace(/[\\%_]/g, '\\$&')}%`;
    const where = nameContains(tx, search);
    const [count] = await tx`select count(*)::int as total from organizations o where ${where}`;
    const rows = await summaries(tx, where, input.limit, (input.page - 1) * input.limit);
    return {
      data: await withUsage(tx, [...rows]),
      total: Number(count!.total),
      page: input.page,
      limit: input.limit,
    };
  });
}

export function getOrganization(sql: Sql, orgId: string) {
  return readOnly(sql, async (tx) => {
    const [found] = await summaries(tx, isOrganization(tx, orgId), 1, 0);
    if (!found) throw new NotFoundException('Organization not found');
    const defaultMode = process.env.MAIL_DEFAULT_DELIVERY_MODE || 'live';
    const details = {
      member_list:
        await tx`select u.id,u.name,u.email,m.role,u.mfa_secret is not null as mfa_enabled,m.created_at from memberships m join users u on u.id=m.user_id where m.org_id=${orgId} order by m.created_at`,
      invites:
        await tx`select id,email,role,expires_at,expires_at<=now() as expired from invites where org_id=${orgId} and accepted_at is null order by created_at desc limit 20`,
      environments:
        await tx`select e.id,e.name,coalesce(s.delivery_mode,${defaultMode}) as delivery_mode,s.redirect_to from environments e left join environment_settings s on s.org_id=e.org_id and s.environment_id=e.id where e.org_id=${orgId} order by e.name`,
      domains:
        await tx`select d.id,d.name,d.status,d.sending,d.receiving,d.checked_at,e.name as environment from domains d join environments e on e.id=d.environment_id and e.org_id=d.org_id where d.org_id=${orgId} and d.deleted_at is null order by d.name,e.name`,
    };
    const campaigns =
      await tx`select b.id,b.name,b.status,e.name as environment,b.started_at,b.created_at from broadcasts b join environments e on e.id=b.environment_id and e.org_id=b.org_id where b.org_id=${orgId} order by b.created_at desc limit 10`;
    const [organization] = await withUsage(tx, [found]);
    const results = await orUnavailable(
      tx,
      (point) => point`
        select b.id,count(r.address)::int as recipients,count(r.sent_at)::int as sent,(count(*) filter(where mail_delivered(r.sent_at,r.delivered_at,r.bounced_at)))::int as delivered,
          count(r.opened_at)::int as opened,count(r.bounced_at)::int as bounced,count(r.complained_at)::int as complained
        from (select * from broadcasts where org_id=${orgId} order by created_at desc limit 10) b
        left join messages m on m.org_id=b.org_id and m.environment_id=b.environment_id and m.broadcast_id=b.id
        left join message_recipients r on r.org_id=m.org_id and r.environment_id=m.environment_id and r.message_id=m.id
        group by b.id`,
    );
    const failures = await orUnavailable(
      tx,
      (point) => point`
        select m.id,coalesce(m.subject,m.request->>'subject') as subject,m.status,m.updated_at,e.name as environment,
          coalesce(m.error,(select r.error from message_recipients r where r.org_id=m.org_id and r.environment_id=m.environment_id and r.message_id=m.id and r.error is not null limit 1)) as error
        from messages m join environments e on e.id=m.environment_id and e.org_id=m.org_id
        where m.org_id=${orgId} and m.status in ('failed','bounced','complained') and m.created_at>now()-interval '30 days'
        order by m.created_at desc limit 20`,
    );
    return {
      ...organization!,
      ...details,
      campaigns: campaigns.map((campaign) => {
        const row = results?.find((item) => item.id === campaign.id);
        const number = (key: string) => (row ? Number(row[key]) : null);
        return {
          ...campaign,
          recipients: number('recipients'),
          sent: number('sent'),
          delivered: number('delivered'),
          opened: number('opened'),
          bounced: number('bounced'),
          complained: number('complained'),
        };
      }),
      failures,
    };
  });
}

async function audit(
  tx: Transaction,
  actor: OperatorActor,
  orgId: string,
  action: string,
  metadata: Record<string, unknown>,
) {
  await tx`insert into audit_logs(org_id,actor_id,action,resource_id,metadata) values(${orgId},${actor.actorId},${action},${orgId},${tx.json(toJson({ ...metadata, session_id: actor.sessionId }))})`;
}

function slugify(name: string) {
  return (
    name
      .normalize('NFKD')
      .toLowerCase()
      .replace(/\p{M}/gu, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'organization'
  );
}

async function delivered(name: string, invite: Invite) {
  return { ...invite, email_sent: await emailInvite(name, invite) };
}

export async function onboardOrganization(
  sql: Sql,
  actor: OperatorActor,
  input: { name: string; owner_email: string },
) {
  const { organization, invite } = await sql.begin(async (tx) => {
    await actor.authorize(tx);
    await tx`select pg_advisory_xact_lock(hashtextextended('operator-onboarding',0))`;
    const [duplicate] =
      await tx`select id from organizations where lower(name)=lower(${input.name})`;
    if (duplicate) throw new ConflictException('An organization with this name already exists');
    const base = slugify(input.name);
    const taken = new Set(
      (await tx`select slug from organizations where slug like ${`${base}%`}`).map((row) =>
        String(row.slug),
      ),
    );
    let slug = base;
    for (let suffix = 2; taken.has(slug); suffix++) slug = `${base}-${suffix}`;
    const [created] =
      await tx`insert into organizations(name,slug) values(${input.name},${slug}) returning id,name,slug,created_at`;
    const orgId = String(created!.id);
    for (const name of ['Development', 'Production'])
      await tx`insert into environments(org_id,name) values(${orgId},${name})`;
    const invite = await createInvite(tx, orgId, input.owner_email, 'owner');
    await audit(tx, actor, orgId, 'operator.organization.created', {
      name: input.name,
      owner_email: input.owner_email,
    });
    await actor.authorize(tx);
    return { organization: { ...created!, id: orgId }, invite };
  });
  return { ...organization, invite: await delivered(input.name, invite) };
}

export async function inviteOwner(sql: Sql, actor: OperatorActor, orgId: string, email: string) {
  const { name, invite } = await sql.begin(async (tx) => {
    await actor.authorize(tx);
    const [organization] = await tx`select name from organizations where id=${orgId} for update`;
    if (!organization) throw new NotFoundException('Organization not found');
    const [member] = await tx`select user_id from memberships where org_id=${orgId} limit 1`;
    if (member)
      throw new ConflictException('This organization has members, who manage their own team');
    await tx`update invites set expires_at=now() where org_id=${orgId} and accepted_at is null and expires_at>now()`;
    const invite = await createInvite(tx, orgId, email, 'owner');
    await audit(tx, actor, orgId, 'operator.owner.invited', { owner_email: email });
    await actor.authorize(tx);
    return { name: String(organization.name), invite };
  });
  return delivered(name, invite);
}

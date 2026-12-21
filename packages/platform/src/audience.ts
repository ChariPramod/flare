import { withTenant, toJson } from '@flare/db';
import type { Sql, Transaction } from '@flare/db';
import { csvCell, propertyValid, segmentSchema } from '@flare/shared';
import type { Tenant, Segment, contactSchema } from '@flare/shared';
import { MailError, outbox } from '@flare/mail';
import { z } from 'zod';
export async function upsertContact(
  tx: Transaction,
  tenant: Tenant,
  input: z.infer<typeof contactSchema>,
  updateNames = { first: true, last: true },
) {
  const definitions = await tx`select name,type from contact_properties`;
  for (const [name, value] of Object.entries(input.properties)) {
    const definition = definitions.find((d) => d.name === name);
    if (!definition) throw new MailError(422, `Define contact property ${name} first`);
    if (!propertyValid(String(definition.type), value))
      throw new MailError(422, `Invalid value for ${name}`);
  }
  const [old] = await tx`select id from contacts where email=${input.email}`;
  const [row] =
    await tx`insert into contacts(org_id,environment_id,email,first_name,last_name,properties,unsubscribed) values(${tenant.orgId},${tenant.environmentId},${input.email},${input.first_name},${input.last_name},${tx.json(toJson(input.properties))},${input.unsubscribed ?? false}) on conflict(org_id,environment_id,email) do update set first_name=case when ${updateNames.first} then excluded.first_name else contacts.first_name end,last_name=case when ${updateNames.last} then excluded.last_name else contacts.last_name end,properties=contacts.properties||excluded.properties,unsubscribed=coalesce(${input.unsubscribed ?? null},contacts.unsubscribed),deleted_at=null,updated_at=now() returning *`;
  await outbox(tx, tenant, old ? 'contact.updated' : 'contact.created', {
    id: row!.id,
    email: row!.email,
  });
  return row!;
}
export async function importContacts(
  sql: Sql,
  tenant: Tenant,
  csv: string,
  mapping: Record<string, string>,
) {
  const { importContactFile } = await import('./contact-import.js');
  const normalizedMapping = Object.create(null) as Record<string, string>;
  for (const [source, target] of Object.entries(mapping)) {
    const header = source.replace(/^\uFEFF/, '').trim();
    if (Object.hasOwn(normalizedMapping, header))
      throw new MailError(422, 'Mapped column headers must be distinct after trimming');
    normalizedMapping[header] = target;
  }
  const result = await importContactFile(sql, tenant, {
    source: { format: 'csv', data: csv },
    mapping: normalizedMapping,
  });
  return { imported: result.imported, duplicates: result.duplicates };
}
export function segmentWhere(tx: Transaction, source: Segment) {
  const definition = segmentSchema.parse(source);
  let expression = definition.mode === 'all' ? tx`true` : tx`false`;
  for (const rule of definition.rules) {
    const field =
      rule.field === 'email'
        ? tx`to_jsonb(c.email)`
        : rule.field === 'first_name'
          ? tx`to_jsonb(c.first_name)`
          : rule.field === 'last_name'
            ? tx`to_jsonb(c.last_name)`
            : rule.field === 'unsubscribed'
              ? tx`to_jsonb(c.unsubscribed)`
              : tx`coalesce(nullif(c.properties->${rule.field.slice(11)},'null'::jsonb),(select p.fallback from contact_properties p where p.name=${rule.field.slice(11)}))`;
    const value = tx.json(rule.value ?? null);
    const condition =
      rule.op === 'exists'
        ? tx`(${field} is not null and ${field}!='null'::jsonb)`
        : rule.op === 'eq'
          ? tx`(${field}=${value}::jsonb)`
          : rule.op === 'neq'
            ? tx`(${field} is distinct from ${value}::jsonb)`
            : rule.op === 'contains'
              ? tx`(strpos(${field}#>>'{}',${String(rule.value ?? '')})>0)`
              : rule.op === 'gt'
                ? tx`(jsonb_typeof(${field})='number' and ${field}>${value}::jsonb)`
                : tx`(jsonb_typeof(${field})='number' and ${field}<${value}::jsonb)`;
    expression =
      definition.mode === 'all'
        ? tx`(${expression} and ${condition})`
        : tx`(${expression} or ${condition})`;
  }
  return expression;
}
export async function updatePreferences(
  sql: Sql,
  tenant: Tenant,
  contactId: string,
  input: { unsubscribed?: boolean; topics?: Record<string, boolean> },
) {
  return withTenant(sql, tenant, async (tx) => {
    const [contact] =
      await tx`select id,unsubscribed from contacts where id=${contactId} and deleted_at is null for update`;
    if (!contact) throw new MailError(404, 'Contact not found');
    if (input.unsubscribed !== undefined)
      await tx`update contacts set unsubscribed=${input.unsubscribed},updated_at=now() where id=${contactId}`;
    for (const [topic, enabled] of Object.entries(input.topics ?? {})) {
      const exists = await tx`select id from audience_topics where id=${topic}`;
      if (!exists.length) throw new MailError(422, 'Audience topic not found');
      await tx`insert into contact_topic_preferences(org_id,environment_id,contact_id,topic_id,enabled) values(${tenant.orgId},${tenant.environmentId},${contactId},${topic},${enabled}) on conflict(org_id,environment_id,contact_id,topic_id) do update set enabled=excluded.enabled`;
    }
    await outbox(tx, tenant, 'contact.preferences_updated', { id: contactId, ...input });
    return { success: true };
  });
}

const uuid = z.string().uuid();
export const contactFilterSchema = z.object({
  q: z.string().max(120).default(''),
  segment_id: uuid.optional(),
  list_id: uuid.optional(),
  status: z.enum(['subscribed', 'unsubscribed', 'blocked']).optional(),
});
export type ContactFilter = z.infer<typeof contactFilterSchema>;
export const contactBulkSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.enum(['add_to_list', 'remove_from_list']),
      ids: z.array(uuid).min(1).max(100),
      list_id: uuid,
    })
    .strict(),
  z
    .object({ action: z.enum(['unsubscribe', 'delete']), ids: z.array(uuid).min(1).max(100) })
    .strict(),
]);
const maxExport = 50000;
const blockedReason = (tx: Transaction) =>
  tx`(select s.reason from suppressions s where s.org_id=c.org_id and s.address=c.email)`;
async function contactMatch(tx: Transaction, filter: ContactFilter) {
  const search = `%${filter.q.trim().replace(/[\\%_]/g, '\\$&')}%`;
  let match = tx`c.deleted_at is null and (c.email ilike ${search} or c.first_name ilike ${search} or c.last_name ilike ${search} or concat_ws(' ',c.first_name,c.last_name) ilike ${search})`;
  if (filter.segment_id) {
    const [segment] =
      await tx`select definition from audience_segments where id=${filter.segment_id}`;
    if (!segment) throw new MailError(404, 'Segment not found');
    match = tx`${match} and ${segmentWhere(tx, segment.definition as Segment)}`;
  }
  if (filter.list_id) {
    const [list] = await tx`select id from contact_lists where id=${filter.list_id}`;
    if (!list) throw new MailError(404, 'Contact list not found');
    match = tx`${match} and exists (select 1 from contact_list_members m where m.list_id=${filter.list_id} and m.contact_id=c.id and m.org_id=c.org_id and m.environment_id=c.environment_id)`;
  }
  if (filter.status === 'unsubscribed') match = tx`${match} and c.unsubscribed`;
  if (filter.status === 'blocked')
    match = tx`${match} and not c.unsubscribed and ${blockedReason(tx)} is not null`;
  if (filter.status === 'subscribed')
    match = tx`${match} and not c.unsubscribed and ${blockedReason(tx)} is null`;
  return { match };
}
export async function listContacts(
  sql: Sql,
  tenant: Tenant,
  input: ContactFilter & { page: number; limit: number },
) {
  return withTenant(sql, tenant, async (tx) => {
    const { match } = await contactMatch(tx, input);
    const [count] = await tx`select count(*)::int as total from contacts c where ${match}`;
    return {
      data: await tx`select c.*,${blockedReason(tx)} as blocked_reason from contacts c where ${match} order by c.created_at desc,c.id desc limit ${input.limit} offset ${(input.page - 1) * input.limit}`,
      total: Number(count!.total),
      page: input.page,
      limit: input.limit,
    };
  });
}
export async function contactSummary(sql: Sql, tenant: Tenant) {
  return withTenant(sql, tenant, async (tx) => {
    const [row] =
      await tx`select count(*)::int as total,count(*) filter (where c.unsubscribed)::int as unsubscribed,count(*) filter (where not c.unsubscribed and ${blockedReason(tx)} is not null)::int as blocked,count(*) filter (where c.created_at>now()-interval '30 days')::int as added_30d,count(*) filter (where c.unsubscribed_at>now()-interval '30 days' and c.unsubscribed_at>c.created_at)::int as unsubscribed_30d from contacts c where c.deleted_at is null`;
    const total = Number(row!.total),
      unsubscribed = Number(row!.unsubscribed),
      blocked = Number(row!.blocked);
    return {
      total,
      subscribed: total - unsubscribed - blocked,
      unsubscribed,
      blocked,
      added_30d: Number(row!.added_30d),
      unsubscribed_30d: Number(row!.unsubscribed_30d),
    };
  });
}
export async function exportContacts(sql: Sql, tenant: Tenant, filter: ContactFilter) {
  return withTenant(sql, tenant, async (tx) => {
    const { match } = await contactMatch(tx, filter);
    const properties = (await tx`select name from contact_properties order by name`).map((row) =>
      String(row.name),
    );
    const rows =
      await tx`select c.email,c.first_name,c.last_name,c.unsubscribed,c.unsubscribed_at,c.created_at,c.properties,${blockedReason(tx)} as blocked_reason from contacts c where ${match} order by c.created_at desc,c.id desc limit ${maxExport + 1}`;
    if (rows.length > maxExport)
      throw new MailError(
        422,
        'An export holds up to 50,000 contacts. Choose a list or a segment to export fewer.',
      );
    const columns = [
      'email',
      'first_name',
      'last_name',
      'unsubscribed',
      'unsubscribed_at',
      'blocked_reason',
      'added_at',
    ];
    const text = (value: unknown) => (value instanceof Date ? value.toISOString() : (value ?? ''));
    return [
      [...columns, ...properties].map(csvCell).join(','),
      ...rows.map((row) =>
        [
          row.email,
          row.first_name,
          row.last_name,
          row.unsubscribed,
          text(row.unsubscribed_at),
          text(row.blocked_reason),
          text(row.created_at),
          ...properties.map((name) => text((row.properties as Record<string, unknown>)[name])),
        ]
          .map(csvCell)
          .join(','),
      ),
    ].join('\r\n');
  });
}
export async function contactDetail(sql: Sql, tenant: Tenant, id: string) {
  return withTenant(sql, tenant, async (tx) => {
    const [row] =
      await tx`select c.*,${blockedReason(tx)} as blocked_reason,(select b.name from broadcast_recipients r join broadcasts b on b.id=r.broadcast_id and b.org_id=r.org_id and b.environment_id=r.environment_id where r.contact_id=c.id and r.org_id=c.org_id and r.environment_id=c.environment_id and r.unsubscribed_at is not null and c.unsubscribed order by r.unsubscribed_at desc limit 1) as unsubscribed_from from contacts c where c.id=${id} and c.deleted_at is null`;
    if (!row) throw new MailError(404, 'Contact not found');
    return {
      ...row,
      topics:
        await tx`select t.id,t.name,coalesce(p.enabled,t.default_opt_in) as enabled from audience_topics t left join contact_topic_preferences p on p.topic_id=t.id and p.contact_id=${id} and p.org_id=t.org_id and p.environment_id=t.environment_id order by t.name`,
      lists:
        await tx`select l.id,l.name from contact_lists l join contact_list_members m on m.list_id=l.id and m.org_id=l.org_id and m.environment_id=l.environment_id where m.contact_id=${id} order by l.name`,
    };
  });
}
export async function contactActivity(sql: Sql, tenant: Tenant, id: string) {
  return withTenant(sql, tenant, async (tx) => {
    const [contact] = await tx`select id from contacts where id=${id} and deleted_at is null`;
    if (!contact) throw new MailError(404, 'Contact not found');
    return tx`select m.id,coalesce(m.subject,m.request->>'subject','') as subject,m.created_at,m.broadcast_id,b.name as campaign,m.automation_run_id is not null as automated,coalesce(r.status,m.status) as status,r.sent_at,r.delivered_at,r.opened_at,r.clicked_at,r.bounced_at,r.complained_at from messages m join contacts c on c.id=m.contact_id and c.org_id=m.org_id and c.environment_id=m.environment_id left join message_recipients r on r.message_id=m.id and r.org_id=m.org_id and r.environment_id=m.environment_id and r.address=c.email left join broadcasts b on b.id=m.broadcast_id and b.org_id=m.org_id and b.environment_id=m.environment_id where m.contact_id=${id} order by m.created_at desc,m.id desc limit 50`;
  });
}
export async function changeContacts(
  sql: Sql,
  tenant: Tenant,
  input: z.infer<typeof contactBulkSchema>,
) {
  return withTenant(sql, tenant, async (tx) => {
    if (input.action === 'add_to_list' || input.action === 'remove_from_list') {
      const [list] = await tx`select id from contact_lists where id=${input.list_id} for update`;
      if (!list) throw new MailError(404, 'Contact list not found');
      const rows =
        input.action === 'add_to_list'
          ? await tx`insert into contact_list_members(org_id,environment_id,list_id,contact_id) select c.org_id,c.environment_id,${input.list_id},c.id from contacts c where c.id in ${tx(input.ids)} and c.deleted_at is null on conflict do nothing returning contact_id`
          : await tx`delete from contact_list_members where list_id=${input.list_id} and contact_id in ${tx(input.ids)} returning contact_id`;
      await tx`update contact_lists set updated_at=now() where id=${input.list_id}`;
      return { changed: rows.length };
    }
    if (input.action === 'unsubscribe') {
      const rows =
        await tx`update contacts set unsubscribed=true,updated_at=now() where id in ${tx(input.ids)} and deleted_at is null and not unsubscribed returning id`;
      for (const row of rows)
        await outbox(tx, tenant, 'contact.preferences_updated', { id: row.id, unsubscribed: true });
      return { changed: rows.length };
    }
    const rows =
      await tx`update contacts set deleted_at=now(),unsubscribed=true,updated_at=now() where id in ${tx(input.ids)} and deleted_at is null returning id`;
    for (const row of rows) await outbox(tx, tenant, 'contact.deleted', { id: row.id });
    return { changed: rows.length };
  });
}
export async function saveContactList(sql: Sql, tenant: Tenant, name: string, id?: string) {
  return withTenant(sql, tenant, async (tx) => {
    const [taken] =
      await tx`select id from contact_lists where name=${name} and id is distinct from ${id ?? null}::uuid`;
    if (taken) throw new MailError(409, 'A list with this name already exists');
    const [row] = id
      ? await tx`update contact_lists set name=${name},updated_at=now() where id=${id} returning *`
      : await tx`insert into contact_lists(org_id,environment_id,name) values(${tenant.orgId},${tenant.environmentId},${name}) on conflict do nothing returning *`;
    if (!row)
      throw id
        ? new MailError(404, 'Contact list not found')
        : new MailError(409, 'A list with this name already exists');
    return row;
  });
}
export async function retireAudience(
  sql: Sql,
  tenant: Tenant,
  kind: 'list' | 'segment' | 'topic',
  id: string,
) {
  return (await sql.begin(async (tx) => {
    const owned = tx`id=${id} and org_id=${tenant.orgId} and environment_id=${tenant.environmentId} and deleted_at is null`;
    const [row] =
      kind === 'list'
        ? await tx`update contact_lists set deleted_at=now(),updated_at=now(),name=id::text where ${owned} returning id`
        : kind === 'segment'
          ? await tx`update audience_segments set deleted_at=now(),updated_at=now() where ${owned} returning id`
          : await tx`update audience_topics set deleted_at=now(),updated_at=now() where ${owned} returning id`;
    if (!row) throw new MailError(404, `${kind[0]!.toUpperCase()}${kind.slice(1)} not found`);
    const busy =
      await tx`select name from broadcasts where org_id=${tenant.orgId} and environment_id=${tenant.environmentId} and status in ('scheduled','sending') and ${id} in (list_id,segment_id,topic_id) limit 5`;
    if (busy.length)
      throw new MailError(
        409,
        `Used by campaigns that are scheduled or sending: ${busy.map((item) => item.name).join(', ')}. Cancel them or wait until they are sent.`,
      );
    return { id, deleted: true };
  })) as { id: string; deleted: boolean };
}
export async function previewSegment(sql: Sql, tenant: Tenant, definition: Segment) {
  return withTenant(sql, tenant, async (tx) => {
    const match = segmentWhere(tx, definition);
    const [row] =
      await tx`select count(*)::int as total,count(*) filter (where not c.unsubscribed and ${blockedReason(tx)} is null)::int as subscribed from contacts c where c.deleted_at is null and ${match}`;
    return {
      total: Number(row!.total),
      subscribed: Number(row!.subscribed),
      sample:
        await tx`select c.id,c.email from contacts c where c.deleted_at is null and ${match} order by c.created_at desc,c.id desc limit 5`,
    };
  });
}

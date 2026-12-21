import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withTenant, toJson } from '@flare/db';
import type { Sql, Transaction } from '@flare/db';
import { fingerprint, templateSchema, validateTemplate } from '@flare/shared';
import type { Principal, Segment, Tenant } from '@flare/shared';
import { address, MailError, outbox } from '@flare/mail';
import { segmentWhere } from './audience.js';

const uuid = z.string().uuid();
export const maxDesignBytes = 256 * 1024;
export const designSchema = z
  .record(z.unknown())
  .refine((value) => Buffer.byteLength(JSON.stringify(value)) <= maxDesignBytes, {
    message: 'The saved design must be at most 256 KB',
  });
const variantSchema = z
  .object({
    name: z.string().trim().min(1).max(50),
    subject: templateSchema.shape.subject,
    html: templateSchema.shape.html.optional(),
    text: templateSchema.shape.text,
    weight: z.number().int().min(1).max(100).default(1),
  })
  .strict()
  .refine((variant) => variant.html || !variant.text, {
    message: 'A version with its own text needs its own HTML',
  });
export type CampaignVariant = z.infer<typeof variantSchema>;
const draftFields = z
  .object({
    name: z.string().trim().min(1).max(120),
    sender: z.string().trim().min(3).max(998),
    template_id: uuid.optional(),
    template_version: z.number().int().positive().optional(),
    content: templateSchema.optional(),
    list_id: uuid.nullable().default(null),
    segment_id: uuid.nullable().default(null),
    topic_id: uuid.nullable().default(null),
    rate_per_second: z.number().int().min(1).max(50).default(10),
    design: designSchema.nullable().optional(),
    variants: z.array(variantSchema).max(5).optional(),
    test_percent: z.number().int().min(1).max(99).nullable().optional(),
    winner_metric: z.enum(['open', 'click']).nullable().optional(),
    decide_after_seconds: z.number().int().min(60).max(2_592_000).nullable().optional(),
  })
  .strict();
function checkDraft(input: z.infer<typeof draftFields>, ctx: z.RefinementCtx) {
  const versions = input.variants ?? [];
  const settings = [input.test_percent, input.winner_metric, input.decide_after_seconds].filter(
    (value) => value != null,
  ).length;
  if (versions.length === 1)
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'An A/B test needs two versions' });
  if (new Set(versions.map((version) => version.name)).size !== versions.length)
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Give each version its own name' });
  if (versions.length ? settings % 3 !== 0 : settings > 0)
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'An A/B test needs versions, a test share, a winner rule and a wait together',
    });
  if (input.list_id && input.segment_id)
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Choose a contact list or a segment' });
  if (
    input.content
      ? input.template_id !== undefined || input.template_version !== undefined
      : !input.template_id || !input.template_version
  )
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Supply email content or a template ID and version',
    });
}
export const campaignDraftSchema = draftFields.superRefine(checkDraft);
export const campaignUpdateSchema = draftFields
  .extend({ updated_at: z.string().datetime({ offset: true }).optional() })
  .superRefine(checkDraft);
export type CampaignDraft = z.infer<typeof campaignDraftSchema>;
export type CampaignUpdate = z.infer<typeof campaignUpdateSchema>;
type AudienceSelection = {
  list_id?: string | null;
  segment_id?: string | null;
  topic_id?: string | null;
};

/** Resolve only tenant-visible selectors; a missing list must never widen to all contacts. */
export async function campaignAudienceMatch(tx: Transaction, selection: AudienceSelection) {
  if (selection.list_id && selection.segment_id)
    throw new MailError(422, 'Choose a contact list or a segment');
  let match = tx`true`;
  if (selection.list_id) {
    const [list] = await tx`select id from contact_lists where id=${selection.list_id}`;
    if (!list) throw new MailError(422, 'Contact list not found in this environment');
    match = tx`exists(select 1 from contact_list_members lm where lm.list_id=${selection.list_id} and lm.org_id=c.org_id and lm.environment_id=c.environment_id and lm.contact_id=c.id)`;
  }
  if (selection.segment_id) {
    const [segment] =
      await tx`select definition from audience_segments where id=${selection.segment_id}`;
    if (!segment) throw new MailError(422, 'Segment not found in this environment');
    match = segmentWhere(tx, segment.definition as Segment);
  }
  if (selection.topic_id) {
    const [topic] = await tx`select id from audience_topics where id=${selection.topic_id}`;
    if (!topic) throw new MailError(422, 'Audience topic not found in this environment');
  }
  return { match };
}

/** Counts are mutually exclusive, with the same preference checks used before delivery. */
export async function campaignAudienceSummary(
  tx: Transaction,
  selection: AudienceSelection,
  snapshotId?: string,
) {
  const { match: currentMatch } = await campaignAudienceMatch(tx, selection);
  const match = snapshotId
    ? tx`exists(select 1 from broadcast_recipients r where r.broadcast_id=${snapshotId} and r.org_id=c.org_id and r.environment_id=c.environment_id and r.contact_id=c.id)`
    : currentMatch;
  const topicEnabled = selection.topic_id
    ? tx`coalesce((select coalesce(p.enabled,t.default_opt_in) from audience_topics t left join contact_topic_preferences p on p.org_id=t.org_id and p.environment_id=t.environment_id and p.topic_id=t.id and p.contact_id=c.id where t.id=${selection.topic_id} and t.org_id=c.org_id and t.environment_id=c.environment_id),false)`
    : tx`true`;
  const included = snapshotId ? tx`true` : tx`c.deleted_at is null`;
  const reason = tx`case when c.deleted_at is not null then 'deleted' when c.unsubscribed then 'unsubscribed' when exists(select 1 from suppressions s where s.org_id=c.org_id and s.address=c.email) then 'suppressed' when not ${topicEnabled} then 'topic_opt_out' else 'eligible' end`;
  const counts =
    await tx`select ${reason} as reason,count(*)::int as count from contacts c where ${included} and ${match} group by 1`;
  const count = (key: string) => Number(counts.find((row) => row.reason === key)?.count ?? 0);
  const sample =
    await tx`select c.id,c.email,c.first_name,c.last_name from contacts c where c.deleted_at is null and ${match} and ${reason}='eligible' order by c.email,c.id limit 5`;
  return {
    total: counts.reduce((total, row) => total + Number(row.count), 0),
    eligible: count('eligible'),
    excluded: {
      unsubscribed: count('unsubscribed'),
      suppressed: count('suppressed'),
      topic_opt_out: count('topic_opt_out'),
      deleted: count('deleted'),
    },
    sample: sample.map((row) => ({
      id: String(row.id),
      email: String(row.email),
      first_name: String(row.first_name),
      last_name: String(row.last_name),
    })),
    snapshot: Boolean(snapshotId),
  };
}

export async function previewCampaignAudience(sql: Sql, tenant: Tenant, id: string) {
  return withTenant(sql, tenant, async (tx) => {
    const [row] = await tx`select * from broadcasts where id=${id}`;
    if (!row) throw new MailError(404, 'Broadcast not found');
    return campaignAudienceSummary(tx, row, row.status === 'draft' ? undefined : String(row.id));
  });
}

function abTest(tx: Transaction, input: CampaignDraft) {
  for (const variant of input.variants ?? []) {
    try {
      validateTemplate({
        subject: variant.subject,
        html: variant.html ?? variant.subject,
        text: variant.text,
        variables: {},
      });
    } catch (error) {
      throw new MailError(422, `Version ${variant.name}: ${(error as Error).message}`);
    }
  }
  return {
    variants: tx.json(toJson(input.variants ?? [])),
    testPercent: input.test_percent ?? null,
    winnerMetric: input.winner_metric ?? null,
    decideAfterSeconds: input.decide_after_seconds ?? null,
  };
}

async function campaignTemplate(
  tx: Transaction,
  principal: Principal,
  campaignId: string,
  input: CampaignDraft,
) {
  if (!input.content) {
    const [template] =
      await tx`select t.id,v.version from email_templates t join template_versions v on v.template_id=t.id and v.org_id=t.org_id and v.environment_id=t.environment_id where t.id=${input.template_id!} and v.version=${input.template_version!} and not t.archived`;
    if (!template) throw new MailError(422, 'Template version not found in this environment');
    return { templateId: String(template.id), version: Number(template.version) };
  }
  const [environment] =
    await tx`select name from environments where id=${principal.environmentId} and org_id=${principal.orgId}`;
  if (!environment) throw new MailError(404, 'Environment not found');
  if (environment.name === 'Production')
    throw new MailError(
      403,
      'Compose campaign content in Development and publish it to Production',
    );
  let content: z.infer<typeof templateSchema>;
  try {
    content = validateTemplate(input.content);
  } catch (error) {
    throw new MailError(422, (error as Error).message);
  }
  // Campaign-owned versions keep edits independent from reusable shared templates.
  const identifier = `campaign-${campaignId}`;
  let [template] =
    await tx`select id,current_version from email_templates where identifier=${identifier} for update`;
  if (template) {
    [template] =
      await tx`update email_templates set current_version=current_version+1,updated_at=now() where id=${template.id} returning id,current_version`;
  } else {
    [template] =
      await tx`insert into email_templates(org_id,environment_id,name,identifier) values(${principal.orgId},${principal.environmentId},${input.name},${identifier}) returning id,current_version`;
  }
  await tx`insert into template_versions(org_id,environment_id,template_id,version,subject,html,text_body,variables,design) values(${principal.orgId},${principal.environmentId},${template!.id},${template!.current_version},${content.subject},${content.html},${content.text ?? null},${tx.json(toJson(content.variables))},${input.design ? tx.json(toJson(input.design)) : null})`;
  await tx`insert into audit_logs(org_id,environment_id,actor_id,action,resource_id,metadata) values(${principal.orgId},${principal.environmentId},${principal.actorId},'template.campaign_version_created',${template!.id},${tx.json({ version: Number(template!.current_version), campaign_id: campaignId })})`;
  return { templateId: String(template!.id), version: Number(template!.current_version) };
}

export async function createCampaign(
  sql: Sql,
  principal: Principal,
  source: CampaignDraft,
  requestKey?: string,
) {
  const input = campaignDraftSchema.parse(source);
  if (requestKey !== undefined && !z.string().min(1).max(200).safeParse(requestKey).success)
    throw new MailError(422, 'Idempotency keys must be 1–200 characters');
  address(input.sender);
  const requestHash = requestKey === undefined ? null : fingerprint(toJson(input));
  return withTenant(sql, principal, async (tx) => {
    if (requestKey !== undefined) {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`${principal.orgId}/${principal.environmentId}/campaign.create/${requestKey}`},0))`;
      const [existing] = await tx`select * from broadcasts where creation_key=${requestKey}`;
      if (existing) {
        if (existing.creation_hash !== requestHash)
          throw new MailError(409, 'Idempotency key was used with a different campaign');
        return existing;
      }
    }
    await campaignAudienceMatch(tx, input);
    const id = randomUUID();
    const template = await campaignTemplate(tx, principal, id, input);
    const test = abTest(tx, input);
    const [row] =
      await tx`insert into broadcasts(id,org_id,environment_id,name,sender,template_id,template_version,list_id,segment_id,topic_id,rate_per_second,design,variants,test_percent,winner_metric,decide_after_seconds,creation_key,creation_hash) values(${id},${principal.orgId},${principal.environmentId},${input.name},${input.sender},${template.templateId},${template.version},${input.list_id},${input.segment_id},${input.topic_id},${input.rate_per_second},${input.design ? tx.json(toJson(input.design)) : null},${test.variants},${test.testPercent},${test.winnerMetric},${test.decideAfterSeconds},${requestKey ?? null},${requestHash}) returning *`;
    await outbox(tx, principal, 'broadcast.created', { id });
    await tx`insert into audit_logs(org_id,environment_id,actor_id,action,resource_id) values(${principal.orgId},${principal.environmentId},${principal.actorId},'broadcast.created',${id})`;
    return row!;
  });
}

export async function updateCampaign(
  sql: Sql,
  principal: Principal,
  id: string,
  source: CampaignUpdate,
) {
  const input = campaignUpdateSchema.parse(source);
  address(input.sender);
  return withTenant(sql, principal, async (tx) => {
    const [old] = await tx`select status,updated_at from broadcasts where id=${id} for update`;
    if (!old) throw new MailError(404, 'Broadcast not found');
    if (old.status !== 'draft') throw new MailError(409, 'Only drafts can be edited');
    if (input.updated_at && Date.parse(input.updated_at) !== old.updated_at.getTime())
      throw new MailError(
        409,
        'Someone else changed this campaign after you opened it. Copy what you want to keep, then reload the page to get the latest version.',
      );
    await campaignAudienceMatch(tx, input);
    const template = await campaignTemplate(tx, principal, id, input);
    const test = input.variants && abTest(tx, input);
    const [row] =
      await tx`update broadcasts set name=${input.name},sender=${input.sender},template_id=${template.templateId},template_version=${template.version},list_id=${input.list_id},segment_id=${input.segment_id},topic_id=${input.topic_id},rate_per_second=${input.rate_per_second},design=${input.design ? tx.json(toJson(input.design)) : null}${test ? tx`,variants=${test.variants},test_percent=${test.testPercent},winner_metric=${test.winnerMetric},decide_after_seconds=${test.decideAfterSeconds}` : tx``},updated_at=now() where id=${id} returning *`;
    await tx`insert into audit_logs(org_id,environment_id,actor_id,action,resource_id) values(${principal.orgId},${principal.environmentId},${principal.actorId},'broadcast.updated',${id})`;
    return row!;
  });
}

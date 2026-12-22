const str = { type: 'string' },
  int = { type: 'integer' },
  bool = { type: 'boolean' },
  json = { type: 'object', additionalProperties: true };
const obj = (
  properties,
  required = Object.keys(properties).filter((key) => !['org_id', 'environment_id'].includes(key)),
) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: true,
});
const arr = (items) => ({ type: 'array', items });
const page = (items) => obj({ data: arr(items), page: int, limit: int }, ['data']);
const entity = obj({ id: str, org_id: str, environment_id: str, created_at: str }, ['id']);
const workflow = obj({
  ...entity.properties,
  identifier: str,
  definition: json,
  source_definition: json,
  revision: int,
  content_dependencies: json,
});
const message = obj({
  ...entity.properties,
  status: str,
  request: json,
  error: { type: 'string', nullable: true },
  next_attempt_at: str,
  hold_reason: { type: 'string', nullable: true },
  traffic_class: { type: 'string', enum: ['transactional', 'marketing'], nullable: true },
  scheduled_at: str,
  delivery_started_at: { type: 'string', nullable: true },
  route_snapshot: { type: 'object', additionalProperties: true, nullable: true },
  attempts: arr(
    obj({
      provider: str,
      instance_id: str,
      ordinal: int,
      status: str,
      error: { type: 'string', nullable: true },
      diagnostics: json,
      started_at: str,
      finished_at: { type: 'string', nullable: true },
    }),
  ),
});
const domain = obj({
  ...entity.properties,
  name: str,
  status: str,
  ownership_status: str,
  dmarc_evidence: json,
  readiness: obj({
    environment: str,
    blockers: arr(str),
    transports: arr(
      obj({
        transport_instance: str,
        provider: str,
        ready: bool,
        blockers: arr(str),
        dkim_aligned: { type: 'boolean', nullable: true },
        spf_aligned: { type: 'boolean', nullable: true },
      }),
    ),
  }),
  records: arr(json),
  sending: bool,
  receiving: bool,
  enforce_tls: bool,
});
const sendingPolicy = obj({
  org_id: str,
  name: str,
  state: { type: 'string', enum: ['pending_review', 'approved', 'suspended'] },
  revision: int,
  daily_limit: int,
  per_minute_limit: int,
  complaint_threshold: int,
  hard_bounce_rate: { type: 'number' },
  hard_bounce_min: int,
  marketing_enabled: bool,
  default_traffic_class: { type: 'string', nullable: true },
  trust_tier: str,
  route_bindings: json,
  suspension_reason: { type: 'string', nullable: true },
  reviewed_at: { type: 'string', nullable: true },
  updated_at: str,
  usage: obj({ reserved: int, sent_24h: int }),
  feedback: obj({
    recipients_24h: int,
    hard_bounces: int,
    complaints: int,
    unknown: int,
    latest_at: { type: 'string', nullable: true },
  }),
});
const publication = obj(
  {
    id: str,
    status: { type: 'string', enum: ['pending', 'failed', 'completed', 'superseded'] },
    error: { type: 'string', nullable: true },
    items: arr(
      obj({
        id: str,
        kind: str,
        identifier: str,
        status: str,
        attempts: int,
        error: { type: 'string', nullable: true },
      }),
    ),
  },
  ['id', 'status'],
);
const mappings = {
  AudienceController_contactLists: arr(
    obj({
      ...entity.properties,
      name: str,
      updated_at: str,
      contact_count: int,
    }),
  ),
  AudienceController_csv: obj(
    {
      imported: int,
      duplicates: int,
      created: int,
      updated: int,
      skipped_deleted: int,
      list_id: { type: 'string', format: 'uuid', nullable: true },
      list_name: { type: 'string', nullable: true },
    },
    ['imported', 'duplicates'],
  ),
  AudienceController_importPreview: obj(
    {
      headers: arr(str),
      sample: arr(arr(str)),
      rows: int,
      sheets: arr(str),
      sheet: str,
      validation: obj({
        valid: int,
        duplicates: int,
        errors: arr(obj({ row: int, message: str })),
        error_count: int,
        existing: int,
        skipped_deleted: int,
      }),
    },
    ['headers', 'sample', 'rows'],
  ),
  AudienceController_campaignAudience: obj({
    total: int,
    eligible: int,
    excluded: obj({ unsubscribed: int, suppressed: int, topic_opt_out: int, deleted: int }),
    sample: arr(obj({ id: str, email: str, first_name: str, last_name: str })),
    snapshot: bool,
  }),
  WorkflowController_inbox: obj(
    {
      subscriberId: str,
      subscriberHash: str,
      applicationIdentifier: { type: 'string', nullable: true },
      backendUrl: str,
      socketUrl: str,
      socketOptions: obj({
        socketType: { type: 'string', enum: ['self-hosted'] },
        transports: {
          type: 'array',
          items: { type: 'string', enum: ['websocket'] },
          minItems: 1,
          maxItems: 1,
        },
        auth: obj({ flareSessionId: { type: 'string', format: 'uuid' } }),
        reconnectionAttempts: int,
        reconnectionDelayMax: int,
        timeout: int,
      }),
    },
    ['subscriberId', 'subscriberHash', 'applicationIdentifier', 'backendUrl', 'socketUrl'],
  ),
  MailController_capabilities: obj({
    attachment_max_bytes: int,
    attachment_max_count: int,
    mime_max_bytes: int,
  }),
  MailController_sendingPolicy: sendingPolicy,
  OperatorController_policies: arr(sendingPolicy),
  OperatorController_policy: sendingPolicy,
  OperatorController_update: sendingPolicy,
  OperatorController_credential: sendingPolicy,
  OperatorController_session: obj({
    user: obj({ id: str, email: str }, ['id', 'email']),
    step_up_required: bool,
    verified_until: { type: 'string', nullable: true },
  }),
  OperatorController_stepUp: obj({ verified_until: str }),
  OperatorController_routes: arr(json),
  OperatorController_createRoute: json,
  OperatorController_audit: arr(json),
  WorkflowController_list: page(workflow),
  WorkflowController_get: workflow,
  WorkflowController_create: workflow,
  WorkflowController_update: workflow,
  WorkflowController_trigger: obj({
    transactionId: str,
    ids: arr(str),
    status: str,
    recipients: int,
  }),
  WorkflowController_bulk: obj({ data: arr(json) }),
  WorkflowController_activity: page(
    obj({
      ...entity.properties,
      workflow_id: str,
      transaction_id: str,
      parent_transaction_id: str,
      status: str,
      attempts: int,
      error: { type: 'string', nullable: true },
      cancellation_status: str,
    }),
  ),
  WorkflowController_activityDetail: obj({
    ...entity.properties,
    workflow_id: str,
    transaction_id: str,
    parent_transaction_id: str,
    status: str,
    attempts: int,
    error: { type: 'string', nullable: true },
    cancellation_status: str,
    updated_at: str,
    payload: json,
    engine: {},
    engine_observation: obj({
      status: { type: 'string', enum: ['available', 'unavailable', 'not_found', 'not_requested'] },
      checked_at: { type: 'string', format: 'date-time', nullable: true },
      partial: { type: 'boolean' },
      notifications: arr(
        obj({
          id: str,
          status: {
            type: 'string',
            enum: ['pending', 'running', 'completed', 'failed', 'canceled', 'unknown'],
          },
          created_at: { type: 'string', format: 'date-time', nullable: true },
          updated_at: { type: 'string', format: 'date-time', nullable: true },
          jobs: arr(
            obj({
              id: { type: 'string', nullable: true },
              type: str,
              status: {
                type: 'string',
                enum: [
                  'pending',
                  'queued',
                  'running',
                  'completed',
                  'failed',
                  'delayed',
                  'canceled',
                  'merged',
                  'skipped',
                  'unknown',
                ],
              },
              created_at: { type: 'string', format: 'date-time', nullable: true },
              updated_at: { type: 'string', format: 'date-time', nullable: true },
            }),
          ),
        }),
      ),
    }),
    cancellation: obj({
      eligible: { type: 'boolean' },
      transaction_id: str,
      scope: { type: 'string', enum: ['trigger'] },
      reason: {
        type: 'string',
        enum: ['queued', 'pending_action', 'local_state', 'unknown', 'no_pending_action'],
      },
    }),
  }),
  WorkflowController_subscribers: page(
    obj({ ...entity.properties, subscriber_id: str, profile: json, preferences: json }),
  ),
  WorkflowController_topics: arr(obj({ ...entity.properties, key: str, name: str })),
  MailController_send: obj({ id: str }),
  MailController_batch: obj({ data: arr(obj({ id: str })) }),
  MailController_list: arr(
    obj({
      id: str,
      domain_id: str,
      from: str,
      subject: str,
      status: str,
      scheduled_at: str,
      next_attempt_at: str,
      hold_reason: { type: 'string', nullable: true },
      traffic_class: { type: 'string', nullable: true },
      created_at: str,
    }),
  ),
  MailController_get: message,
  MailController_source: obj({ source: str }),
  MailController_domains: arr(domain),
  MailController_domain: domain,
  MailController_createDomain: obj({ id: str, name: str, status: str, records: arr(json) }),
  MailController_verify: obj({ id: str, status: str }),
  MailController_updateDomain: obj({ id: str, status: str, records: arr(json) }),
  MailController_suppressions: arr(
    obj({ email: str, reason: str, protected: bool, created_at: str }),
  ),
  MailController_suppressionTotals: obj({
    total: int,
    reasons: arr(obj({ reason: str, count: int })),
  }),
  PublicationController_create: publication,
  PublicationController_list: arr(publication),
  PublicationController_detail: publication,
  PublicationController_retry: obj({ id: str, status: str }),
  PublicationController_diff: obj({
    diff_token: str,
    workflows: arr(json),
    automations: arr(json),
    layouts: arr(json),
    translations: arr(json),
  }),
  DeadLettersController_list: page(
    obj({
      id: str,
      kind: {
        type: 'string',
        enum: ['workflow', 'email', 'webhook', 'inbound', 'forward', 'automation', 'publication'],
      },
      status: str,
      error: { type: 'string', nullable: true },
      attempts: int,
      created_at: str,
      redrivable: bool,
    }),
  ),
  DeadLettersController_redrive: obj({ id: str, kind: str, status: str }),
  InboundController_list: page(
    obj({
      ...entity.properties,
      domain_id: str,
      subject: { type: 'string', nullable: true },
      status: str,
      mail_from: str,
      rcpt_to: str,
    }),
  ),
  InboundController_detail: obj({
    ...entity.properties,
    subject: { type: 'string', nullable: true },
    status: str,
    mail_from: str,
    rcpt_to: str,
    attachments: arr(json),
    attempts: arr(json),
  }),
  InboundController_body: obj({ html: str, text: str }, []),
  InboundController_raw: obj({ filename: str, content: str, content_type: str }),
  InboundController_attachment: obj({ filename: str, content: str, content_type: str }),
  InboundController_rules: arr(json),
  ContentController_list: arr(
    obj({
      ...entity.properties,
      identifier: str,
      name: str,
      current_version: int,
      html: str,
      translations: bool,
    }),
  ),
  ContentController_dictionaries: arr(
    obj({
      locale: str,
      current_version: int,
      entries: { type: 'object', additionalProperties: str },
    }),
  ),
  ContentController_dictionary: obj({
    locale: str,
    version: int,
    entries: { type: 'object', additionalProperties: str },
  }),
  ContentController_preview: obj({ definition: json, resolved: json, dependencies: json }),
  AudienceController_contacts: page(
    obj({
      ...entity.properties,
      email: str,
      first_name: { type: 'string', nullable: true },
      last_name: { type: 'string', nullable: true },
      properties: json,
      unsubscribed: bool,
    }),
  ),
  AudienceController_preflight: obj({
    revision: str,
    sandbox: bool,
    checked_at: str,
    ready: bool,
    can_test: bool,
    checks: arr(
      obj(
        {
          id: str,
          status: { type: 'string', enum: ['pass', 'warning', 'blocked'] },
          message: str,
          href: str,
          code: str,
        },
        ['id', 'status', 'message', 'href'],
      ),
    ),
    quota: obj({ remaining: int, daily_limit: int, per_minute_limit: int }),
    audience: {
      ...obj({
        total: int,
        eligible: int,
        excluded: obj({ unsubscribed: int, suppressed: int, topic_opt_out: int, deleted: int }),
        sample: arr(obj({ id: str, email: str, first_name: str, last_name: str })),
        snapshot: bool,
      }),
      nullable: true,
    },
  }),
  AudienceController_testEmail: obj({
    data: arr(obj({ id: str, status: str })),
    sandbox: bool,
    template_version: int,
    revision: str,
    replay_until: str,
  }),
  AudienceController_draftPreview: obj({
    subject: str,
    html: str,
    text: { type: 'string', nullable: true },
    missing_variables: arr(str),
    missing_variable_count: int,
  }),
  AudienceController_templates: arr(json),
  AudienceController_broadcasts: arr(json),
  AudienceController_properties: arr(json),
  AudienceController_segments: arr(json),
  AudienceController_topics: arr(json),
  AutomationController_list: arr(json),
  AutomationController_runs: arr(json),
  OperationsController_endpoints: arr(json),
  OperationsController_deliveries: page(json),
  OperationsController_logs: page(json),
  OperationsController_logTotals: obj({
    window_hours: int,
    total: int,
    classes: arr(obj({ status_class: int, count: int })),
  }),
  OperationsController_alerts: arr(json),
  IdentityController_environments: arr(json),
  IdentityController_keys: arr(json),
  IdentityController_team: arr(json),
  IdentityController_invites: arr(obj({ id: str, email: str, role: str, expires_at: str })),
  IdentityController_auditLogs: arr(json),
  IntegrationController_list: arr(json),
  IntegrationController_catalog: arr(json),
};
// Reconciliation exposes a deliberately closed metadata projection, never run payloads.
const reconciliationRun = {
  id: str,
  workflow_id: str,
  transaction_id: str,
  parent_transaction_id: { type: 'string', nullable: true },
  status: str,
  attempts: int,
  cancellation_status: str,
  created_at: { type: 'string', format: 'date-time' },
  updated_at: { type: 'string', format: 'date-time' },
  queue_presence: { type: 'string', enum: ['unknown'] },
  replay_allowed: { type: 'boolean', enum: [false] },
};
function closed(schema) {
  if (Array.isArray(schema)) return schema.map(closed);
  if (!schema || typeof schema !== 'object') return schema;
  return {
    ...Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, closed(value)])),
    ...(schema.type === 'object' ? { additionalProperties: false } : {}),
  };
}
mappings.WorkflowController_reconciliation = closed(
  obj({
    data: arr(obj(reconciliationRun)),
    before: { type: 'string', format: 'date-time' },
    next_cursor: { type: 'string', nullable: true },
  }),
);
mappings.WorkflowController_inspection = closed(
  obj({
    ...reconciliationRun,
    engine_observation: mappings.WorkflowController_activityDetail.properties.engine_observation,
    cancellation: mappings.WorkflowController_activityDetail.properties.cancellation,
    observation_age_ms: { type: 'number', minimum: 0, nullable: true },
    partial: bool,
  }),
);
export function responseFor(id) {
  if (id === 'BrowserTransfersController_issue')
    return {
      schema: obj({
        url: { type: 'string', format: 'uri' },
        method: { type: 'string', enum: ['GET', 'POST'] },
        token: str,
        expires_at: { type: 'string', format: 'date-time' },
      }),
      description:
        'Session-only, short-lived browser transfer grant bound to the organization, environment and exact operation. Send grants bind exact UTF-8 body bytes and idempotency key. Redemption requires the configured browser Origin and a live session. Tokens are returned only in this no-store response and must never be put in a URL.',
    };
  if (id === 'OperationsController_exportLogs') return { schema: str, contentType: 'text/csv' };
  if (id === 'InboundController_raw' || id === 'InboundController_attachment')
    return {
      schema: mappings[id],
      binary: id === 'InboundController_raw' ? 'message/rfc822' : '*/*',
      description:
        'Defaults to the compatible JSON/base64 response. Request format=binary for a bounded attachment download with Content-Disposition and no-store. Browser transfer grants select the exact binary target.',
    };
  return { schema: mappings[id] ?? json };
}

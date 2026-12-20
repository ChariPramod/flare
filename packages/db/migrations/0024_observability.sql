ALTER TABLE webhook_endpoints ADD COLUMN domain_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE webhook_endpoints ADD COLUMN tags jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(tags) = 'object');

ALTER TABLE webhook_deliveries ADD COLUMN replaying boolean NOT NULL DEFAULT false;
ALTER TABLE webhook_deliveries ADD COLUMN resume_at timestamptz;
CREATE INDEX webhook_deliveries_endpoint_due ON webhook_deliveries(endpoint_id,next_attempt_at) WHERE status = 'pending';
CREATE INDEX webhook_deliveries_in_flight ON webhook_deliveries(endpoint_id,lease_until) WHERE status = 'delivering';
CREATE INDEX webhook_deliveries_endpoint_created ON webhook_deliveries(endpoint_id,created_at);
CREATE INDEX webhook_deliveries_event ON webhook_deliveries(org_id,environment_id,event_id);
CREATE INDEX webhook_attempts_tenant_started ON webhook_attempts(org_id,environment_id,started_at);

ALTER TABLE event_outbox ADD COLUMN test boolean NOT NULL DEFAULT false;
CREATE INDEX event_outbox_target ON event_outbox(target_endpoint_id) WHERE target_endpoint_id IS NOT NULL;
CREATE INDEX event_outbox_finished ON event_outbox(created_at) WHERE dispatched_at IS NOT NULL AND automation_dispatched_at IS NOT NULL;

ALTER TABLE request_logs ADD COLUMN user_agent text;
CREATE INDEX request_logs_created ON request_logs(created_at);

CREATE INDEX delivery_events_tenant_type ON delivery_events(org_id,environment_id,type,created_at);
CREATE INDEX idempotency_expires ON idempotency(expires_at);

CREATE TABLE alert_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  name text NOT NULL,
  metric text NOT NULL CHECK (metric IN ('bounce_rate','complaint_rate','delivery_latency','queue_depth','webhook_failures','quota_usage')),
  threshold double precision NOT NULL CHECK (threshold >= 0),
  window_minutes integer NOT NULL CHECK (window_minutes BETWEEN 5 AND 1440),
  minimum_sent integer NOT NULL CHECK (minimum_sent >= 0),
  emails text[] NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT true,
  last_value double precision,
  evaluated_at timestamptz,
  recovering_since timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id,environment_id,id),
  FOREIGN KEY (org_id,environment_id) REFERENCES environments(org_id,id)
);
CREATE INDEX alert_rules_due ON alert_rules(evaluated_at NULLS FIRST) WHERE enabled;

ALTER TABLE operation_alerts ADD COLUMN rule_id uuid;
ALTER TABLE operation_alerts ADD COLUMN details jsonb NOT NULL DEFAULT '{}';
ALTER TABLE operation_alerts ADD COLUMN email_pending boolean NOT NULL DEFAULT false;
ALTER TABLE operation_alerts ADD FOREIGN KEY (org_id,environment_id,rule_id) REFERENCES alert_rules(org_id,environment_id,id) ON DELETE SET NULL (rule_id);
CREATE UNIQUE INDEX operation_alerts_open_rule ON operation_alerts(rule_id) WHERE resolved_at IS NULL;
CREATE INDEX operation_alerts_email ON operation_alerts(created_at) WHERE email_pending;
CREATE INDEX operation_alerts_tenant_created ON operation_alerts(org_id,environment_id,created_at DESC,id DESC);

CREATE FUNCTION mail_provider(address text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN split_part(address,'@',2) IN ('gmail.com','googlemail.com') THEN 'gmail.com'
    WHEN split_part(address,'@',2) ~ '^(outlook|hotmail|live|msn)\.[a-z]{2,3}(\.[a-z]{2})?$' THEN 'outlook.com'
    WHEN split_part(address,'@',2) ~ '^(yahoo|ymail|rocketmail|aol)\.[a-z]{2,3}(\.[a-z]{2})?$' THEN 'yahoo.com'
    WHEN split_part(address,'@',2) IN ('icloud.com','me.com','mac.com') THEN 'icloud.com'
    ELSE split_part(address,'@',2)
  END
$$;

ALTER TABLE alert_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_rules FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE,DELETE ON alert_rules TO flare_tenant;
CREATE POLICY tenant_scope ON alert_rules TO flare_tenant USING (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid) WITH CHECK (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid);

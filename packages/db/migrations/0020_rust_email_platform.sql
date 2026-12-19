CREATE TABLE environment_settings (
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  delivery_mode text CHECK (delivery_mode IN ('live','capture','redirect')),
  redirect_to text CHECK (redirect_to = lower(redirect_to)),
  store_content boolean NOT NULL DEFAULT true,
  content_retention_days integer CHECK (content_retention_days BETWEEN 1 AND 3650),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id,environment_id),
  CHECK (delivery_mode IS DISTINCT FROM 'redirect' OR redirect_to IS NOT NULL),
  FOREIGN KEY (org_id,environment_id) REFERENCES environments(org_id,id)
);

ALTER TABLE api_keys ADD COLUMN can_manage_keys boolean NOT NULL DEFAULT false;
ALTER TABLE api_keys ADD CHECK (NOT can_manage_keys OR (permission = 'full_access' AND domain_id IS NULL));

ALTER TABLE messages ADD COLUMN subject text;
ALTER TABLE messages ADD COLUMN template_id uuid;
ALTER TABLE messages ADD COLUMN template_version integer;
ALTER TABLE messages ADD COLUMN last_event text;
ALTER TABLE messages ADD COLUMN sent_at timestamptz;
ALTER TABLE messages ADD COLUMN size_bytes integer;
ALTER TABLE messages ADD COLUMN content_purged_at timestamptz;
CREATE INDEX messages_tenant_created ON messages(org_id,environment_id,created_at DESC,id DESC);
CREATE INDEX messages_tags ON messages USING gin ((request->'tags') jsonb_path_ops);

ALTER TABLE message_recipients ADD COLUMN sent_at timestamptz;
ALTER TABLE message_recipients ADD COLUMN delivered_at timestamptz;
ALTER TABLE message_recipients ADD COLUMN opened_at timestamptz;
ALTER TABLE message_recipients ADD COLUMN clicked_at timestamptz;
ALTER TABLE message_recipients ADD COLUMN bounced_at timestamptz;
ALTER TABLE message_recipients ADD COLUMN complained_at timestamptz;
ALTER TABLE message_recipients ADD COLUMN open_count integer NOT NULL DEFAULT 0;
ALTER TABLE message_recipients ADD COLUMN click_count integer NOT NULL DEFAULT 0;
ALTER TABLE message_recipients ADD COLUMN error text;

CREATE TABLE smtp_exchanges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  message_id uuid NOT NULL,
  attempt_id uuid NOT NULL REFERENCES transport_attempts(id) ON DELETE CASCADE,
  destination text NOT NULL,
  host text,
  remote_ip text,
  tls_version text,
  tls_cipher text,
  reply_code integer,
  enhanced_code text,
  reply text,
  outcome text NOT NULL,
  timings jsonb NOT NULL DEFAULT '{}',
  steps jsonb NOT NULL DEFAULT '[]',
  duration_ms integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id,environment_id,message_id) REFERENCES messages(org_id,environment_id,id)
);
CREATE INDEX smtp_exchanges_message ON smtp_exchanges(org_id,environment_id,message_id,created_at);
CREATE INDEX smtp_exchanges_destination ON smtp_exchanges(org_id,environment_id,destination,created_at DESC);

CREATE INDEX event_outbox_tenant_created ON event_outbox(org_id,environment_id,created_at DESC,id DESC);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['environment_settings','smtp_exchanges'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO flare_tenant',t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I TO flare_tenant USING (org_id = nullif(current_setting(''flare.org_id'',true),'''')::uuid AND environment_id = nullif(current_setting(''flare.environment_id'',true),'''')::uuid) WITH CHECK (org_id = nullif(current_setting(''flare.org_id'',true),'''')::uuid AND environment_id = nullif(current_setting(''flare.environment_id'',true),'''')::uuid)',t);
  END LOOP;
END $$;

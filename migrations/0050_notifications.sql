ALTER TABLE workflow_runs ADD COLUMN definition jsonb;

CREATE TABLE workflow_executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  run_id uuid NOT NULL,
  workflow_id text NOT NULL,
  subscriber_id text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','waiting','completed','failed','canceled')),
  status_reason text,
  step_index integer NOT NULL DEFAULT 0,
  next_step_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  claim_id uuid,
  lease_until timestamptz,
  digest_key text,
  merged_into uuid,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (org_id,environment_id,id),
  UNIQUE (run_id,subscriber_id),
  FOREIGN KEY (org_id,environment_id,run_id) REFERENCES workflow_runs(org_id,environment_id,id) ON DELETE CASCADE
);
CREATE INDEX workflow_executions_due ON workflow_executions(org_id,next_step_at,id) WHERE status IN ('queued','waiting');
CREATE INDEX workflow_executions_listing ON workflow_executions(org_id,environment_id,workflow_id,created_at DESC,id DESC);
CREATE UNIQUE INDEX workflow_executions_digest ON workflow_executions(org_id,environment_id,digest_key) WHERE digest_key IS NOT NULL;
CREATE INDEX workflow_executions_merged ON workflow_executions(merged_into) WHERE merged_into IS NOT NULL;

CREATE TABLE workflow_execution_steps (
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  execution_id uuid NOT NULL,
  step_id text NOT NULL,
  ordinal integer NOT NULL,
  type text NOT NULL,
  status text NOT NULL CHECK (status IN ('running','waiting','completed','failed','canceled','merged','skipped')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  wake_at timestamptz,
  finished_at timestamptz,
  message_id uuid,
  output jsonb,
  error text,
  error_code text,
  PRIMARY KEY (org_id,environment_id,execution_id,step_id),
  FOREIGN KEY (org_id,environment_id,execution_id) REFERENCES workflow_executions(org_id,environment_id,id) ON DELETE CASCADE
);

CREATE TABLE workflow_throttles (
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  key text NOT NULL,
  count integer NOT NULL,
  ends_at timestamptz NOT NULL,
  PRIMARY KEY (org_id,environment_id,key),
  FOREIGN KEY (org_id,environment_id) REFERENCES environments(org_id,id)
);
CREATE INDEX workflow_throttles_ended ON workflow_throttles(ends_at);

CREATE TABLE inbox_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  subscriber_id text NOT NULL,
  execution_id uuid NOT NULL,
  step_id text NOT NULL,
  workflow_id text NOT NULL,
  subject text,
  body text NOT NULL,
  avatar text,
  redirect jsonb,
  primary_action jsonb,
  secondary_action jsonb,
  primary_action_at timestamptz,
  secondary_action_at timestamptz,
  tags text[] NOT NULL DEFAULT '{}',
  severity text NOT NULL DEFAULT 'none',
  data jsonb NOT NULL DEFAULT '{}',
  read_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (execution_id,step_id),
  FOREIGN KEY (org_id,environment_id,subscriber_id) REFERENCES subscribers(org_id,environment_id,subscriber_id) ON DELETE CASCADE
);
CREATE INDEX inbox_items_feed ON inbox_items(org_id,environment_id,subscriber_id,created_at DESC,id DESC);
CREATE INDEX inbox_items_unread ON inbox_items(org_id,environment_id,subscriber_id) WHERE read_at IS NULL AND archived_at IS NULL;
CREATE INDEX inbox_items_changes ON inbox_items(org_id,environment_id,subscriber_id,updated_at);

ALTER TABLE publication_operations DROP CONSTRAINT publication_operations_status_check;
ALTER TABLE publication_operations ADD CONSTRAINT publication_operations_status_check
  CHECK (status IN ('pending','running','failed','completed','superseded'));
DROP INDEX publication_one_active;
CREATE UNIQUE INDEX publication_one_active ON publication_operations(org_id,target_environment_id) WHERE status IN ('pending','running','failed');

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['workflow_executions','workflow_execution_steps','workflow_throttles','inbox_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO flare_tenant',t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I TO flare_tenant USING (org_id = nullif(current_setting(''flare.org_id'',true),'''')::uuid AND environment_id = nullif(current_setting(''flare.environment_id'',true),'''')::uuid) WITH CHECK (org_id = nullif(current_setting(''flare.org_id'',true),'''')::uuid AND environment_id = nullif(current_setting(''flare.environment_id'',true),'''')::uuid)',t);
  END LOOP;
END $$;

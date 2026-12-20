CREATE TABLE event_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  schema jsonb CHECK (jsonb_typeof(schema) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id,environment_id,id),
  UNIQUE (org_id,environment_id,name),
  FOREIGN KEY (org_id,environment_id) REFERENCES environments(org_id,id)
);

ALTER TABLE automations ADD COLUMN graph jsonb;
ALTER TABLE automations ADD COLUMN settings jsonb NOT NULL DEFAULT '{}';
ALTER TABLE automations ADD COLUMN draining boolean NOT NULL DEFAULT false;
ALTER TABLE automations ADD COLUMN webhook_secret_cipher text;
CREATE INDEX automations_tenant_created ON automations(org_id,environment_id,created_at DESC,id DESC);
CREATE INDEX automations_trigger ON automations(org_id,environment_id,(definition->>'trigger')) WHERE enabled;

CREATE FUNCTION discard_stale_automation_graph() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.definition IS DISTINCT FROM OLD.definition AND NEW.graph IS NOT DISTINCT FROM OLD.graph THEN
    NEW.graph := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER automations_discard_stale_graph BEFORE UPDATE ON automations
  FOR EACH ROW EXECUTE FUNCTION discard_stale_automation_graph();

ALTER TABLE automation_events ADD COLUMN caused_by_run_id uuid;

ALTER TABLE automation_runs ADD COLUMN graph jsonb;
ALTER TABLE automation_runs ADD COLUMN settings jsonb NOT NULL DEFAULT '{}';
ALTER TABLE automation_runs ADD COLUMN claim_id uuid;
ALTER TABLE automation_runs ADD COLUMN lease_until timestamptz;
ALTER TABLE automation_runs ADD COLUMN waiting_for text;
ALTER TABLE automation_runs ADD COLUMN status_reason text;
ALTER TABLE automation_runs ADD COLUMN retry_of uuid UNIQUE;
ALTER TABLE automation_runs DROP CONSTRAINT automation_runs_status_check;
ALTER TABLE automation_runs ADD CONSTRAINT automation_runs_status_check
  CHECK (status IN ('queued','waiting','completed','failed','canceled','skipped'));
CREATE INDEX automation_runs_tenant_created ON automation_runs(org_id,environment_id,automation_id,created_at DESC,id DESC);
CREATE INDEX automation_runs_contact ON automation_runs(org_id,environment_id,contact_id,automation_id);
CREATE INDEX automation_runs_active_contact ON automation_runs(org_id,environment_id,contact_id) WHERE status IN ('queued','waiting');

ALTER TABLE automation_steps ADD COLUMN output jsonb;
ALTER TABLE automation_steps ADD COLUMN error_code text;

CREATE INDEX messages_automation_run ON messages(org_id,environment_id,automation_run_id) WHERE automation_run_id IS NOT NULL;

ALTER TABLE event_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_definitions FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE,DELETE ON event_definitions TO flare_tenant;
CREATE POLICY tenant_scope ON event_definitions TO flare_tenant
  USING (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid)
  WITH CHECK (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid);

CREATE INDEX messages_due ON messages(org_id,next_attempt_at) WHERE delivery_finished_at IS NULL AND claim_id IS NULL;
CREATE INDEX messages_claimed ON messages(lease_until) WHERE claim_id IS NOT NULL;
CREATE INDEX messages_unpurged ON messages(org_id,environment_id,created_at) WHERE content_purged_at IS NULL AND delivery_finished_at IS NOT NULL;
CREATE INDEX delivery_events_feedback ON delivery_events(org_id,created_at) WHERE type IN ('bounced','complained');

CREATE TABLE sending_usage (
  org_id uuid NOT NULL REFERENCES organizations(id),
  minute timestamptz NOT NULL,
  recipients integer NOT NULL,
  PRIMARY KEY(org_id,minute)
);
ALTER TABLE sending_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE sending_usage FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE,DELETE ON sending_usage TO flare_tenant;
CREATE POLICY org_scope ON sending_usage TO flare_tenant USING (org_id=nullif(current_setting('flare.org_id',true),'')::uuid) WITH CHECK (org_id=nullif(current_setting('flare.org_id',true),'')::uuid);

CREATE FUNCTION sending_usage_minute(state text,consumed_at timestamptz) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE state WHEN 'reserved' THEN 'infinity'::timestamptz WHEN 'consumed' THEN date_trunc('minute',consumed_at) END
$$;
CREATE FUNCTION count_sending_usage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  before timestamptz;
  after timestamptz;
BEGIN
  IF TG_OP<>'INSERT' THEN before=sending_usage_minute(OLD.state,OLD.consumed_at); END IF;
  IF TG_OP<>'DELETE' THEN after=sending_usage_minute(NEW.state,NEW.consumed_at); END IF;
  IF before IS NOT DISTINCT FROM after THEN RETURN NULL; END IF;
  IF before IS NOT NULL THEN
    UPDATE sending_usage SET recipients=recipients-1 WHERE org_id=OLD.org_id AND minute=before;
  END IF;
  IF after IS NOT NULL THEN
    INSERT INTO sending_usage(org_id,minute,recipients) VALUES (NEW.org_id,after,1)
      ON CONFLICT (org_id,minute) DO UPDATE SET recipients=sending_usage.recipients+1;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER sending_quota_usage_counter AFTER INSERT OR UPDATE OR DELETE ON sending_quota FOR EACH ROW EXECUTE FUNCTION count_sending_usage();

INSERT INTO sending_usage(org_id,minute,recipients)
  SELECT org_id,sending_usage_minute(state,consumed_at),count(*) FROM sending_quota
  WHERE state='reserved' OR (state='consumed' AND consumed_at>now()-interval '25 hours') GROUP BY 1,2;

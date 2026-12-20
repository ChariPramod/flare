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

CREATE FUNCTION finish_canceled_message() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.delivery_finished_at := coalesce(NEW.delivery_finished_at,now());
  NEW.last_event := 'canceled';
  RETURN NEW;
END $$;
CREATE TRIGGER messages_finish_canceled BEFORE UPDATE OF status ON messages
  FOR EACH ROW WHEN (NEW.status = 'canceled' AND OLD.status <> 'canceled') EXECUTE FUNCTION finish_canceled_message();

CREATE TABLE contact_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('subscribed','unsubscribed','segment_added','segment_removed','topic_opted_in','topic_opted_out')),
  subject_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id,environment_id,contact_id) REFERENCES contacts(org_id,environment_id,id)
);
CREATE INDEX contact_events_contact ON contact_events(org_id,environment_id,contact_id,created_at DESC,id DESC);
ALTER TABLE contact_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_events FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE,DELETE ON contact_events TO flare_tenant;
CREATE POLICY tenant_scope ON contact_events TO flare_tenant
  USING (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid)
  WITH CHECK (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid);

CREATE FUNCTION record_contact_subscription() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO contact_events(org_id,environment_id,contact_id,type)
    VALUES (NEW.org_id,NEW.environment_id,NEW.id,CASE WHEN NEW.unsubscribed THEN 'unsubscribed' ELSE 'subscribed' END);
  RETURN NULL;
END $$;
CREATE TRIGGER contacts_record_opt_out AFTER INSERT ON contacts FOR EACH ROW
  WHEN (NEW.unsubscribed) EXECUTE FUNCTION record_contact_subscription();
CREATE TRIGGER contacts_record_subscription AFTER UPDATE OF unsubscribed ON contacts FOR EACH ROW
  WHEN (NEW.unsubscribed IS DISTINCT FROM OLD.unsubscribed) EXECUTE FUNCTION record_contact_subscription();

CREATE FUNCTION record_segment_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO contact_events(org_id,environment_id,contact_id,type,subject_id)
    SELECT org_id,environment_id,contact_id,CASE TG_OP WHEN 'INSERT' THEN 'segment_added' ELSE 'segment_removed' END,list_id
    FROM changed;
  RETURN NULL;
END $$;
CREATE TRIGGER contact_list_members_record_added AFTER INSERT ON contact_list_members
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION record_segment_changes();
CREATE TRIGGER contact_list_members_record_removed AFTER DELETE ON contact_list_members
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION record_segment_changes();

CREATE FUNCTION record_topic_choice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO contact_events(org_id,environment_id,contact_id,type,subject_id)
    VALUES (NEW.org_id,NEW.environment_id,NEW.contact_id,CASE WHEN NEW.enabled THEN 'topic_opted_in' ELSE 'topic_opted_out' END,NEW.topic_id);
  RETURN NULL;
END $$;
CREATE TRIGGER contact_topic_preferences_record_choice AFTER INSERT ON contact_topic_preferences FOR EACH ROW
  EXECUTE FUNCTION record_topic_choice();
CREATE TRIGGER contact_topic_preferences_record_change AFTER UPDATE OF enabled ON contact_topic_preferences FOR EACH ROW
  WHEN (NEW.enabled IS DISTINCT FROM OLD.enabled) EXECUTE FUNCTION record_topic_choice();

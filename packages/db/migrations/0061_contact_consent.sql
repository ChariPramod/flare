ALTER TABLE contacts ADD COLUMN consent_source text
  CHECK (consent_source IN ('api','dashboard','import','automation','recipient'));
UPDATE contacts c SET consent_source = 'recipient' WHERE c.unsubscribed AND EXISTS (
  SELECT 1 FROM broadcast_recipients r WHERE r.org_id = c.org_id AND r.environment_id = c.environment_id
    AND r.contact_id = c.id AND r.unsubscribed_at IS NOT NULL);
CREATE FUNCTION set_contact_consent_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.consent_source := nullif(current_setting('flare.consent_source',true),'');
  RETURN NEW;
END $$;
CREATE TRIGGER contacts_consent_on_insert BEFORE INSERT ON contacts
  FOR EACH ROW EXECUTE FUNCTION set_contact_consent_source();
CREATE TRIGGER contacts_consent_on_update BEFORE UPDATE OF unsubscribed, deleted_at ON contacts
  FOR EACH ROW WHEN (NEW.unsubscribed IS DISTINCT FROM OLD.unsubscribed OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL))
  EXECUTE FUNCTION set_contact_consent_source();
ALTER TABLE contact_imports DROP CONSTRAINT contact_imports_status_check;
ALTER TABLE contact_imports ADD CONSTRAINT contact_imports_status_check
  CHECK (status IN ('uploading','queued','in_progress','completed','failed','canceled'));

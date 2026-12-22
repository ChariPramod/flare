ALTER TABLE contacts ADD COLUMN unsubscribed_at timestamptz;
CREATE FUNCTION set_contact_unsubscribed_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.unsubscribed_at := CASE WHEN NEW.unsubscribed THEN now() END;
  RETURN NEW;
END $$;
CREATE TRIGGER contacts_unsubscribed_on_insert BEFORE INSERT ON contacts
  FOR EACH ROW WHEN (NEW.unsubscribed) EXECUTE FUNCTION set_contact_unsubscribed_at();
CREATE TRIGGER contacts_unsubscribed_on_update BEFORE UPDATE OF unsubscribed ON contacts
  FOR EACH ROW WHEN (NEW.unsubscribed IS DISTINCT FROM OLD.unsubscribed) EXECUTE FUNCTION set_contact_unsubscribed_at();

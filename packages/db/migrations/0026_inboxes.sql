ALTER TABLE inbound_messages ADD COLUMN parse_at timestamptz;
ALTER TABLE inbound_messages ADD COLUMN sender_address text;
ALTER TABLE inbound_messages ADD COLUMN sender_name text;
ALTER TABLE inbound_messages ADD COLUMN to_addresses text[] NOT NULL DEFAULT '{}';
ALTER TABLE inbound_messages ADD COLUMN cc_addresses text[] NOT NULL DEFAULT '{}';
ALTER TABLE inbound_messages ADD COLUMN reply_to_addresses text[] NOT NULL DEFAULT '{}';
ALTER TABLE inbound_messages ADD COLUMN received_for text[] NOT NULL DEFAULT '{}';
ALTER TABLE inbound_messages ADD COLUMN message_id text;
ALTER TABLE inbound_messages ADD COLUMN reference_ids text[] NOT NULL DEFAULT '{}';
ALTER TABLE inbound_messages ADD COLUMN remote_ip text;
ALTER TABLE inbound_messages ADD COLUMN helo text;
ALTER TABLE inbound_messages ADD COLUMN authentication jsonb;
ALTER TABLE inbound_messages ADD COLUMN spam jsonb;
ALTER TABLE inbound_messages ADD COLUMN automated boolean NOT NULL DEFAULT false;
ALTER TABLE inbound_messages ADD COLUMN simulated boolean NOT NULL DEFAULT false;
CREATE INDEX inbound_tenant_created ON inbound_messages(org_id,environment_id,created_at DESC,id DESC);
ALTER TABLE inbound_attachments ADD COLUMN content_disposition text;
ALTER TABLE inbound_attachments ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();
CREATE INDEX inbound_attachments_message ON inbound_attachments(inbound_id,created_at,id);

CREATE TABLE inboxes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  domain_id uuid NOT NULL,
  email_address text NOT NULL CHECK (email_address = lower(email_address)),
  receiving_address text CHECK (receiving_address = lower(receiving_address)),
  name text NOT NULL,
  from_name text,
  agent_id uuid NOT NULL DEFAULT gen_random_uuid(),
  agent_instructions text,
  agent_tone text CHECK (agent_tone IN ('concise_professional','concise_casual','expanded_professional','expanded_casual')),
  agent_actions text[] NOT NULL DEFAULT '{}',
  agent_auto_send boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id,environment_id,id),
  CONSTRAINT inboxes_email_address UNIQUE (org_id,environment_id,email_address),
  CONSTRAINT inboxes_receiving_address UNIQUE (org_id,environment_id,receiving_address),
  FOREIGN KEY (org_id,environment_id,domain_id) REFERENCES domains(org_id,environment_id,id)
);

CREATE TABLE inbound_routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  domain_id uuid NOT NULL,
  recipient text,
  webhook_id uuid,
  inbox_id uuid,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(webhook_id,inbox_id) = 1),
  FOREIGN KEY (org_id,environment_id,domain_id) REFERENCES domains(org_id,environment_id,id),
  FOREIGN KEY (org_id,environment_id,webhook_id) REFERENCES webhook_endpoints(org_id,environment_id,id) ON DELETE CASCADE,
  FOREIGN KEY (org_id,environment_id,inbox_id) REFERENCES inboxes(org_id,environment_id,id) ON DELETE CASCADE
);
CREATE INDEX inbound_routes_domain ON inbound_routes(domain_id);

CREATE TABLE inbox_labels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  inbox_id uuid NOT NULL,
  name text NOT NULL,
  color text NOT NULL CHECK (color ~ '^#[0-9A-F]{6}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id,environment_id,id),
  FOREIGN KEY (org_id,environment_id,inbox_id) REFERENCES inboxes(org_id,environment_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX inbox_labels_name ON inbox_labels(inbox_id,lower(name));

CREATE TABLE inbox_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  inbox_id uuid NOT NULL,
  subject text,
  subject_key text NOT NULL,
  folder text NOT NULL CHECK (folder IN ('inbox','archive','spam','sent','trash')),
  delete_after timestamptz,
  claim_id uuid,
  claimed_by text,
  claimed_until timestamptz,
  last_activity_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id,environment_id,id),
  CHECK ((folder = 'trash') = (delete_after IS NOT NULL)),
  FOREIGN KEY (org_id,environment_id,inbox_id) REFERENCES inboxes(org_id,environment_id,id) ON DELETE CASCADE
);
CREATE INDEX inbox_threads_activity ON inbox_threads(inbox_id,last_activity_at DESC,id DESC);
CREATE INDEX inbox_threads_subject ON inbox_threads(inbox_id,md5(subject_key));
CREATE INDEX inbox_threads_expired ON inbox_threads(delete_after) WHERE delete_after IS NOT NULL;

CREATE TABLE inbox_thread_labels (
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  label_id uuid NOT NULL,
  PRIMARY KEY (thread_id,label_id),
  FOREIGN KEY (org_id,environment_id,thread_id) REFERENCES inbox_threads(org_id,environment_id,id) ON DELETE CASCADE,
  FOREIGN KEY (org_id,environment_id,label_id) REFERENCES inbox_labels(org_id,environment_id,id) ON DELETE CASCADE
);
CREATE INDEX inbox_thread_labels_label ON inbox_thread_labels(label_id);

CREATE TABLE inbox_emails (
  inbox_id uuid NOT NULL,
  id uuid NOT NULL,
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  direction text NOT NULL CHECK (direction IN ('inbound','outbound')),
  sender text NOT NULL,
  to_addresses text[] NOT NULL DEFAULT '{}',
  cc_addresses text[] NOT NULL DEFAULT '{}',
  bcc_addresses text[] NOT NULL DEFAULT '{}',
  reply_to_addresses text[] NOT NULL DEFAULT '{}',
  participants text[] NOT NULL,
  subject text,
  message_id text,
  has_attachment boolean NOT NULL,
  read boolean NOT NULL,
  received_at timestamptz NOT NULL,
  search tsvector NOT NULL,
  PRIMARY KEY (inbox_id,id),
  FOREIGN KEY (org_id,environment_id,inbox_id) REFERENCES inboxes(org_id,environment_id,id) ON DELETE CASCADE,
  FOREIGN KEY (org_id,environment_id,thread_id) REFERENCES inbox_threads(org_id,environment_id,id) ON DELETE CASCADE
);
CREATE INDEX inbox_emails_thread ON inbox_emails(thread_id,received_at,id);
CREATE INDEX inbox_emails_message_id ON inbox_emails(inbox_id,md5(message_id));
CREATE INDEX inbox_emails_search ON inbox_emails USING gin(search);

CREATE TABLE inbox_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  inbox_id uuid NOT NULL,
  thread_id uuid,
  reply_to_email_id uuid,
  to_addresses text[] NOT NULL DEFAULT '{}',
  cc_addresses text[] NOT NULL DEFAULT '{}',
  bcc_addresses text[] NOT NULL DEFAULT '{}',
  subject text,
  html text,
  text_body text,
  author text NOT NULL DEFAULT 'user' CHECK (author IN ('user','agent')),
  needs_approval boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL,
  email_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id,environment_id,id),
  CHECK ((thread_id IS NULL) = (reply_to_email_id IS NULL)),
  FOREIGN KEY (org_id,environment_id,inbox_id) REFERENCES inboxes(org_id,environment_id,id) ON DELETE CASCADE,
  FOREIGN KEY (org_id,environment_id,thread_id) REFERENCES inbox_threads(org_id,environment_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX inbox_drafts_reply ON inbox_drafts(inbox_id,reply_to_email_id) WHERE email_id IS NULL;
CREATE INDEX inbox_drafts_unsent ON inbox_drafts(inbox_id,updated_at DESC,id DESC) WHERE email_id IS NULL;
CREATE INDEX inbox_drafts_thread ON inbox_drafts(thread_id) WHERE thread_id IS NOT NULL;

CREATE TABLE inbox_draft_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  filename text NOT NULL,
  content_type text NOT NULL,
  size integer NOT NULL,
  content bytea,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (org_id,environment_id,draft_id) REFERENCES inbox_drafts(org_id,environment_id,id) ON DELETE CASCADE
);
CREATE INDEX inbox_draft_files_draft ON inbox_draft_files(draft_id,created_at,id);

CREATE TABLE inbox_outgoing (
  inbox_id uuid NOT NULL,
  message_id uuid NOT NULL,
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (inbox_id,message_id),
  FOREIGN KEY (org_id,environment_id,inbox_id) REFERENCES inboxes(org_id,environment_id,id) ON DELETE CASCADE,
  FOREIGN KEY (org_id,environment_id,message_id) REFERENCES messages(org_id,environment_id,id) ON DELETE CASCADE
);
CREATE INDEX inbox_outgoing_created ON inbox_outgoing(created_at);

CREATE FUNCTION queue_inbox_outgoing() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO inbox_outgoing(inbox_id,message_id,org_id,environment_id)
  SELECT i.id,NEW.id,NEW.org_id,NEW.environment_id FROM inboxes i
  WHERE i.org_id = NEW.org_id AND i.environment_id = NEW.environment_id AND i.email_address = NEW.envelope_from;
  RETURN NULL;
END $$;
CREATE TRIGGER messages_inbox_outgoing AFTER INSERT ON messages FOR EACH ROW
  WHEN (NEW.broadcast_id IS NULL AND NEW.automation_run_id IS NULL)
  EXECUTE FUNCTION queue_inbox_outgoing();

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['inboxes','inbound_routes','inbox_labels','inbox_threads','inbox_thread_labels','inbox_emails','inbox_drafts','inbox_draft_files','inbox_outgoing'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO flare_tenant',t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I TO flare_tenant USING (org_id = nullif(current_setting(''flare.org_id'',true),'''')::uuid AND environment_id = nullif(current_setting(''flare.environment_id'',true),'''')::uuid) WITH CHECK (org_id = nullif(current_setting(''flare.org_id'',true),'''')::uuid AND environment_id = nullif(current_setting(''flare.environment_id'',true),'''')::uuid)',t);
  END LOOP;
END $$;

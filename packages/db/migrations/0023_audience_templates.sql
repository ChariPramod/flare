ALTER TABLE contact_properties ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE contact_properties ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX contact_properties_id ON contact_properties(id);

CREATE INDEX contacts_tenant_created ON contacts(org_id,environment_id,created_at DESC,id DESC) WHERE deleted_at IS NULL;

ALTER TABLE contact_lists ADD COLUMN deleted_at timestamptz;
ALTER TABLE audience_segments ADD COLUMN deleted_at timestamptz;
ALTER TABLE audience_topics ADD COLUMN deleted_at timestamptz;
ALTER TABLE audience_topics ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE audience_topics ADD COLUMN visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private'));
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['contact_lists','audience_segments','audience_topics'] LOOP
    EXECUTE format('ALTER POLICY tenant_scope ON %I USING (deleted_at IS NULL AND org_id = nullif(current_setting(''flare.org_id'',true),'''')::uuid AND environment_id = nullif(current_setting(''flare.environment_id'',true),'''')::uuid)',t);
  END LOOP;
END $$;

ALTER TABLE email_templates ADD COLUMN draft jsonb CHECK (jsonb_typeof(draft) = 'object');
CREATE INDEX email_templates_tenant_created ON email_templates(org_id,environment_id,created_at DESC,id DESC) WHERE NOT archived;
ALTER TABLE template_versions ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE template_versions ADD COLUMN sender text;
ALTER TABLE template_versions ADD COLUMN reply_to text[] NOT NULL DEFAULT '{}';
ALTER TABLE template_versions ADD COLUMN definitions jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(definitions) = 'array');

ALTER TABLE broadcasts DROP CONSTRAINT broadcasts_rate_per_second_check;
ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_rate_per_second_check CHECK (rate_per_second BETWEEN 1 AND 500);
ALTER TABLE broadcasts ADD COLUMN reply_to text[] NOT NULL DEFAULT '{}';
ALTER TABLE broadcasts ADD COLUMN preview_text text;
ALTER TABLE broadcasts ADD COLUMN audience_pending boolean NOT NULL DEFAULT false;
ALTER TABLE broadcasts ADD COLUMN variants jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(variants) = 'array');
ALTER TABLE broadcasts ADD COLUMN test_percent integer CHECK (test_percent BETWEEN 1 AND 99);
ALTER TABLE broadcasts ADD COLUMN winner_metric text CHECK (winner_metric IN ('open','click'));
ALTER TABLE broadcasts ADD COLUMN decide_after_seconds integer CHECK (decide_after_seconds BETWEEN 60 AND 2592000);
ALTER TABLE broadcasts ADD COLUMN decide_at timestamptz;
ALTER TABLE broadcasts ADD COLUMN winner smallint;
ALTER TABLE broadcasts ADD CHECK (num_nonnulls(test_percent,winner_metric,decide_after_seconds) IN (0,3));
CREATE INDEX broadcasts_tenant_created ON broadcasts(org_id,environment_id,created_at DESC,id DESC);
ALTER TABLE broadcast_recipients ADD COLUMN variant smallint;
ALTER TABLE broadcast_recipients ADD COLUMN unsubscribed_at timestamptz;
CREATE INDEX messages_contact ON messages(contact_id,created_at DESC) WHERE contact_id IS NOT NULL;

CREATE TABLE contact_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading','queued','in_progress','completed','failed')),
  plan jsonb NOT NULL DEFAULT '{}',
  total integer NOT NULL DEFAULT 0,
  created integer NOT NULL DEFAULT 0,
  updated integer NOT NULL DEFAULT 0,
  skipped integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  parts integer NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (org_id,environment_id,id),
  FOREIGN KEY (org_id,environment_id) REFERENCES environments(org_id,id)
);
CREATE INDEX contact_imports_tenant_created ON contact_imports(org_id,environment_id,created_at DESC,id DESC);
CREATE INDEX contact_imports_open ON contact_imports(created_at) WHERE status IN ('uploading','queued','in_progress');
CREATE TABLE contact_import_parts (
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  import_id uuid NOT NULL,
  position integer NOT NULL,
  first_line bigint NOT NULL,
  data bytea NOT NULL,
  PRIMARY KEY (import_id,position),
  FOREIGN KEY (org_id,environment_id,import_id) REFERENCES contact_imports(org_id,environment_id,id) ON DELETE CASCADE
);
CREATE TABLE contact_import_errors (
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  import_id uuid NOT NULL,
  line bigint NOT NULL,
  email text,
  message text NOT NULL,
  PRIMARY KEY (import_id,line),
  FOREIGN KEY (org_id,environment_id,import_id) REFERENCES contact_imports(org_id,environment_id,id) ON DELETE CASCADE
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['contact_imports','contact_import_parts','contact_import_errors'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO flare_tenant',t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I TO flare_tenant USING (org_id = nullif(current_setting(''flare.org_id'',true),'''')::uuid AND environment_id = nullif(current_setting(''flare.environment_id'',true),'''')::uuid) WITH CHECK (org_id = nullif(current_setting(''flare.org_id'',true),'''')::uuid AND environment_id = nullif(current_setting(''flare.environment_id'',true),'''')::uuid)',t);
  END LOOP;
END $$;

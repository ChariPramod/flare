CREATE TABLE dmarc_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  domain_id uuid NOT NULL,
  reporter text NOT NULL CHECK (length(reporter) BETWEEN 1 AND 255),
  report_id text NOT NULL CHECK (length(report_id) BETWEEN 1 AND 255),
  policy text NOT NULL,
  begins_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id,environment_id,id),
  UNIQUE (domain_id,reporter,report_id),
  FOREIGN KEY (org_id,environment_id,domain_id) REFERENCES domains(org_id,environment_id,id)
);
CREATE INDEX dmarc_reports_domain_ends ON dmarc_reports(domain_id,ends_at);
CREATE INDEX dmarc_reports_created ON dmarc_reports(created_at);
CREATE TABLE dmarc_sources (
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  report_id uuid NOT NULL,
  ordinal integer NOT NULL,
  source_ip inet NOT NULL,
  messages bigint NOT NULL CHECK (messages >= 0),
  disposition text NOT NULL,
  dkim_pass boolean NOT NULL,
  spf_pass boolean NOT NULL,
  header_from text,
  dkim_domains text[] NOT NULL DEFAULT '{}',
  spf_domains text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (report_id,ordinal),
  FOREIGN KEY (org_id,environment_id,report_id) REFERENCES dmarc_reports(org_id,environment_id,id) ON DELETE CASCADE
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['dmarc_reports','dmarc_sources'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('GRANT SELECT,INSERT,DELETE ON %I TO flare_tenant',t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I TO flare_tenant USING (org_id = nullif(current_setting(''flare.org_id'',true),'''')::uuid AND environment_id = nullif(current_setting(''flare.environment_id'',true),'''')::uuid) WITH CHECK (org_id = nullif(current_setting(''flare.org_id'',true),'''')::uuid AND environment_id = nullif(current_setting(''flare.environment_id'',true),'''')::uuid)',t);
  END LOOP;
END $$;

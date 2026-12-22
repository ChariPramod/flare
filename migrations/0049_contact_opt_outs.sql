CREATE TABLE contact_opt_outs (
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  address_hash bytea NOT NULL CHECK (octet_length(address_hash) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id,environment_id,address_hash),
  FOREIGN KEY (org_id,environment_id) REFERENCES environments(org_id,id)
);
ALTER TABLE contact_opt_outs ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_opt_outs FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,DELETE ON contact_opt_outs TO flare_tenant;
CREATE POLICY tenant_scope ON contact_opt_outs TO flare_tenant
  USING (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid)
  WITH CHECK (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid);

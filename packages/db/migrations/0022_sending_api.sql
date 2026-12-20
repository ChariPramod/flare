ALTER TABLE api_keys ADD COLUMN expires_at timestamptz;
ALTER TABLE api_keys ADD COLUMN replaced_by uuid REFERENCES api_keys(id);

ALTER TABLE suppressions ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX suppressions_id ON suppressions(id);
CREATE INDEX suppressions_org_created ON suppressions(org_id,created_at DESC,id DESC);

ALTER TABLE environment_settings ADD COLUMN test_inbox_cleared_at timestamptz;

CREATE INDEX message_recipients_address ON message_recipients(org_id,environment_id,address);
CREATE INDEX messages_domain_created ON messages(org_id,environment_id,domain_id,created_at DESC);
CREATE INDEX messages_sandbox_created ON messages(org_id,environment_id,created_at DESC) WHERE sandbox;

ALTER TABLE domains ADD COLUMN return_path text CHECK (return_path ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$');
ALTER TABLE domains ADD COLUMN next_dkim_selector text;
ALTER TABLE domains ADD COLUMN next_dkim_public text;
ALTER TABLE domains ADD COLUMN next_dkim_private_cipher text;
ALTER TABLE domains ADD COLUMN deleted_at timestamptz;
ALTER TABLE domains ADD CHECK (num_nonnulls(next_dkim_selector,next_dkim_public,next_dkim_private_cipher) IN (0,3));
CREATE INDEX domains_verified_name ON domains(name) WHERE status = 'verified';
ALTER POLICY tenant_scope ON domains USING (deleted_at IS NULL AND org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid);

CREATE TABLE domain_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  domain_id uuid NOT NULL,
  name text NOT NULL,
  region text NOT NULL,
  token text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','blocked','superseded','canceled')),
  blocked_reason text CHECK (blocked_reason IN ('grace_period','recent_owner_activity','pending_scheduled_emails')),
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  FOREIGN KEY (org_id,environment_id,domain_id) REFERENCES domains(org_id,environment_id,id)
);
CREATE UNIQUE INDEX domain_claims_domain ON domain_claims(domain_id);
CREATE INDEX domain_claims_open ON domain_claims(name) WHERE status IN ('pending','blocked');
ALTER TABLE domain_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE domain_claims FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE,DELETE ON domain_claims TO flare_tenant;
CREATE POLICY tenant_scope ON domain_claims TO flare_tenant USING (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid) WITH CHECK (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid);

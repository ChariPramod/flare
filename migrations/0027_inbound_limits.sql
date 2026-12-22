CREATE TABLE inbound_usage (
  org_id uuid NOT NULL REFERENCES organizations(id),
  day date NOT NULL,
  messages bigint NOT NULL,
  bytes bigint NOT NULL,
  PRIMARY KEY(org_id,day)
);
ALTER TABLE inbound_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbound_usage FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE,DELETE ON inbound_usage TO flare_tenant;
CREATE POLICY org_scope ON inbound_usage TO flare_tenant USING (org_id=nullif(current_setting('flare.org_id',true),'')::uuid) WITH CHECK (org_id=nullif(current_setting('flare.org_id',true),'')::uuid);

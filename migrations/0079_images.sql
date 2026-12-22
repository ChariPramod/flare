CREATE TABLE images (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  token text NOT NULL UNIQUE CHECK (length(token) >= 43),
  object_key text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('image/png','image/jpeg','image/gif','image/webp')),
  size integer NOT NULL CHECK (size > 0),
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id,environment_id) REFERENCES environments(org_id,id)
);
CREATE INDEX images_tenant_created ON images(org_id,environment_id,created_at DESC,id DESC);
ALTER TABLE images ENABLE ROW LEVEL SECURITY;
ALTER TABLE images FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,DELETE ON images TO flare_tenant;
CREATE POLICY tenant_scope ON images TO flare_tenant
  USING (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid)
  WITH CHECK (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid);

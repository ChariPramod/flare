ALTER TABLE email_templates ADD COLUMN former_identifier text;
ALTER TABLE template_versions
  ADD COLUMN created_by uuid,
  ADD COLUMN note text CHECK (length(note) BETWEEN 1 AND 200);
UPDATE template_versions v SET created_by = a.actor_id::uuid FROM audit_logs a
  WHERE a.org_id = v.org_id AND a.environment_id = v.environment_id AND a.resource_id = v.template_id::text
    AND a.action IN ('template.version_created','template.campaign_version_created') AND a.metadata->>'version' = v.version::text
    AND a.actor_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
UPDATE template_versions v SET created_by = a.actor_id::uuid FROM audit_logs a
  WHERE a.org_id = v.org_id AND a.environment_id = v.environment_id AND a.resource_id = v.template_id::text
    AND a.action = 'template.created' AND v.version = 1 AND v.created_by IS NULL
    AND a.actor_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';

ALTER TABLE layout_versions
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN created_by uuid,
  DROP CONSTRAINT layout_versions_org_id_environment_id_layout_id_fkey,
  ADD FOREIGN KEY (org_id,environment_id,layout_id) REFERENCES layouts(org_id,environment_id,id) ON DELETE CASCADE;
ALTER TABLE translation_versions
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN created_by uuid;

CREATE TABLE deleted_content (
  org_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('layout','translation')),
  identifier text NOT NULL,
  last_version integer NOT NULL,
  PRIMARY KEY (org_id,environment_id,kind,identifier),
  FOREIGN KEY (org_id,environment_id) REFERENCES environments(org_id,id)
);
ALTER TABLE deleted_content ENABLE ROW LEVEL SECURITY;
ALTER TABLE deleted_content FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE ON deleted_content TO flare_tenant;
CREATE POLICY tenant_scope ON deleted_content TO flare_tenant
  USING (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid)
  WITH CHECK (org_id = nullif(current_setting('flare.org_id',true),'')::uuid AND environment_id = nullif(current_setting('flare.environment_id',true),'')::uuid);

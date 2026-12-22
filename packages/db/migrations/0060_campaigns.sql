ALTER TABLE broadcasts
  ADD COLUMN created_by uuid,
  ADD COLUMN utm jsonb,
  ADD COLUMN follow_up_of uuid,
  ADD COLUMN follow_up_when text CHECK (follow_up_when IN ('not_opened','not_clicked')),
  ADD CONSTRAINT broadcasts_follow_up CHECK ((follow_up_of IS NULL) = (follow_up_when IS NULL)),
  ADD CONSTRAINT broadcasts_follow_up_of FOREIGN KEY (org_id,environment_id,follow_up_of) REFERENCES broadcasts(org_id,environment_id,id);
UPDATE broadcasts b SET created_by = a.actor_id::uuid FROM audit_logs a
  WHERE a.org_id = b.org_id AND a.environment_id = b.environment_id AND a.action = 'broadcast.created' AND a.resource_id = b.id::text
    AND a.actor_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';

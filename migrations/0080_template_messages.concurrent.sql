CREATE INDEX messages_template ON messages(org_id,environment_id,template_id,created_at DESC) WHERE template_id IS NOT NULL;

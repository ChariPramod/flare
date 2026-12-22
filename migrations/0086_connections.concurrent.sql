CREATE INDEX messages_submitting_key ON messages(org_id,environment_id,submitting_key_id,created_at DESC) WHERE submitting_key_id IS NOT NULL;
CREATE INDEX workflow_execution_steps_message ON workflow_execution_steps(message_id) WHERE message_id IS NOT NULL;

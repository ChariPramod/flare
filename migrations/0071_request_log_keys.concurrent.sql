CREATE INDEX request_logs_idempotency ON request_logs(org_id,environment_id,idempotency_key) WHERE idempotency_key IS NOT NULL;

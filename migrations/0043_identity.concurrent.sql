CREATE INDEX request_logs_key_time ON request_logs(org_id,environment_id,key_id,created_at DESC);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE INDEX transport_attempts_started ON transport_attempts(started_at);
CREATE INDEX messages_failed ON messages(delivery_finished_at) WHERE status = 'failed';

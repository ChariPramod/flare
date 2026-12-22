ALTER TABLE event_outbox ADD COLUMN actor text;
ALTER TABLE event_outbox ALTER COLUMN actor SET DEFAULT nullif(current_setting('flare.actor',true),'');

ALTER TABLE webhook_endpoints ADD COLUMN headers_cipher text;

ALTER TABLE request_logs ADD COLUMN route text;
ALTER TABLE request_logs ADD COLUMN idempotency_key text;

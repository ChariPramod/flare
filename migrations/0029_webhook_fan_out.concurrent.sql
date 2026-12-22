CREATE INDEX event_outbox_waiting ON event_outbox(org_id,created_at) WHERE dispatched_at IS NULL;

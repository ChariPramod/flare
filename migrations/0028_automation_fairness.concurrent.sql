CREATE INDEX automation_runs_org_due ON automation_runs(org_id,next_step_at,id) WHERE status IN ('queued','waiting');
CREATE INDEX automation_events_tenant_pending ON automation_events(org_id,environment_id,created_at,id) WHERE dispatched_at IS NULL;
CREATE INDEX outbox_automation_tenant_pending ON event_outbox(org_id,environment_id,created_at,id) WHERE automation_dispatched_at IS NULL;

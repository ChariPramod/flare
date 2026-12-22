CREATE INDEX workflow_runs_topics ON workflow_runs(org_id,environment_id,created_at) WHERE topics <> '{}';
CREATE INDEX workflow_execution_steps_integration ON workflow_execution_steps(org_id,environment_id,integration_id,started_at,status) WHERE integration_id IS NOT NULL;
CREATE INDEX automation_events_tenant_created ON automation_events(org_id,environment_id,created_at DESC,id DESC);
CREATE INDEX automation_runs_event ON automation_runs(event_id);

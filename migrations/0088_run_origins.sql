ALTER TABLE workflow_runs ADD COLUMN topics text[] NOT NULL DEFAULT '{}';
ALTER TABLE workflow_execution_steps ADD COLUMN integration_id uuid;

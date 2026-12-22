CREATE INDEX workflow_runs_history ON workflow_runs(created_at) WHERE status IN ('accepted','failed','canceled');
CREATE INDEX inbox_items_history ON inbox_items(created_at);
CREATE INDEX contact_events_segments ON contact_events(created_at) WHERE type IN ('segment_added','segment_removed');

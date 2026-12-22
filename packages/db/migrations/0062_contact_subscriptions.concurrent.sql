CREATE INDEX contact_events_subscriptions ON contact_events(org_id,environment_id,created_at) WHERE type IN ('subscribed','unsubscribed');

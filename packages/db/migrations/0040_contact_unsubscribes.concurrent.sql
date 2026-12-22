CREATE INDEX broadcast_recipients_unsubscribed ON broadcast_recipients(contact_id,unsubscribed_at DESC) WHERE unsubscribed_at IS NOT NULL;

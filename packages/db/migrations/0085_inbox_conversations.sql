ALTER TABLE inbox_emails ADD COLUMN snippet text;
ALTER TABLE inbox_emails ADD COLUMN forwarded boolean NOT NULL DEFAULT false;
ALTER TABLE inbox_threads ADD COLUMN assignee_id uuid;
ALTER TABLE inbox_threads ADD COLUMN claim_touched boolean NOT NULL DEFAULT false;
ALTER TABLE inbox_threads ADD COLUMN handled_email_id uuid;
ALTER TABLE inboxes ADD COLUMN agent_include_read boolean NOT NULL DEFAULT false;

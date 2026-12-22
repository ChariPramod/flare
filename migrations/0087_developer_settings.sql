ALTER TABLE environment_settings
  ADD COLUMN default_from text,
  ADD COLUMN default_reply_to text,
  ADD COLUMN log_bodies boolean NOT NULL DEFAULT true,
  ADD COLUMN log_retention_days int CHECK (log_retention_days > 0);
ALTER TABLE environments ADD COLUMN label text;

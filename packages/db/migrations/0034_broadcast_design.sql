ALTER TABLE broadcasts ADD COLUMN design jsonb CHECK (jsonb_typeof(design) = 'object');

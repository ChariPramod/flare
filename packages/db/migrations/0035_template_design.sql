ALTER TABLE template_versions ADD COLUMN design jsonb CHECK (jsonb_typeof(design) = 'object');

CREATE TABLE mail_engine (
  id smallint PRIMARY KEY CHECK (id = 1),
  engine text NOT NULL,
  renewed_at timestamptz NOT NULL
);

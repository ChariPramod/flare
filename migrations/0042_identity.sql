CREATE TABLE one_time_tokens (
  purpose text NOT NULL CHECK (purpose IN ('dashboard_proof','oidc_state','oidc_exchange')),
  token_hash text NOT NULL,
  payload text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (purpose, token_hash)
);
CREATE INDEX one_time_tokens_expiry ON one_time_tokens(expires_at);
CREATE TABLE rate_buckets (
  key text PRIMARY KEY,
  tokens double precision NOT NULL,
  allowed boolean NOT NULL,
  updated_at timestamptz NOT NULL,
  full_at timestamptz NOT NULL
);
CREATE INDEX rate_buckets_full ON rate_buckets(full_at);
ALTER TABLE sessions ADD COLUMN created_ip text;
ALTER TABLE sessions ADD COLUMN user_agent text;
ALTER TABLE sessions ADD COLUMN last_used_at timestamptz;
ALTER TABLE sessions ADD COLUMN last_used_ip text;
ALTER TABLE api_keys ADD COLUMN last_used_ip text;
ALTER TABLE api_keys ADD COLUMN allowed_ips text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(allowed_ips) <= 100);
ALTER TABLE api_keys DROP CONSTRAINT api_keys_permission_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_permission_check
  CHECK (permission IN ('full_access','sending_access','read_only'));
ALTER TABLE api_keys ADD CONSTRAINT api_keys_restricted_hash
  CHECK ((permission <> 'read_only' AND cardinality(allowed_ips) = 0) OR token_hash LIKE 'restricted:%');

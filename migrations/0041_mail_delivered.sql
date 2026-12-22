CREATE FUNCTION mail_delivered(sent_at timestamptz,delivered_at timestamptz,bounced_at timestamptz) RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(delivered_at,sent_at) IS NOT NULL AND bounced_at IS NULL
$$;

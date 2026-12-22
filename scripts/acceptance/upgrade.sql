do $$
declare
  slug text;
  stage text;
  state text;
  org uuid;
  env uuid;
  domain uuid;
  template uuid;
  contact uuid;
  other uuid;
  event uuid;
  marker text;
  done boolean;
begin
  foreach slug in array array['upgrade-a', 'upgrade-b'] loop
    insert into organizations(name, slug) values (slug, slug) returning id into org;
    insert into suppressions(org_id, address, reason, protected)
      values (org, 'complaint@example.net', 'complaint', true), (org, 'manual@example.net', 'manual', false);
    foreach stage in array array['Development', 'Production'] loop
      marker := slug || '/' || stage;
      insert into environments(org_id, name) values (org, stage) returning id into env;
      insert into domains(org_id, environment_id, name, status, dkim_selector, dkim_public, dkim_private_cipher, next_check_at)
        values (org, env, 'upgrade.example.com', 'verified', 'old-selector', 'old-public', 'old-encrypted-key', now() + interval '1 day')
        returning id into domain;
      insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission)
        values (org, env, 'Old key', encode(sha256(convert_to('fl_' || rpad(slug || stage, 43, '0'), 'UTF8')), 'hex'), 'fl_upgrade', 'full_access');
      insert into contacts(org_id, environment_id, email, properties)
        values (org, env, 'reader@example.net', '{"locale":"fr_FR","plan":"pilot"}') returning id into contact;
      insert into subscribers(org_id, environment_id, subscriber_id, profile, preferences)
        values (org, env, 'same-subscriber', '{"locale":"fr_FR"}', '{"email":false}');
      insert into workflows(org_id, environment_id, identifier, definition, revision)
        values (org, env, 'preserved', jsonb_build_object('workflowId', 'preserved', 'name', marker, 'steps', '[]'::jsonb), 3);
      insert into email_templates(org_id, environment_id, name, identifier, current_version)
        values (org, env, 'Preserved template', 'preserved', 2) returning id into template;
      insert into template_versions(org_id, environment_id, template_id, version, subject, html, text_body)
        select org, env, template, version, 'Version ' || version, '<p>' || marker || '/' || version || '</p>', 'Text ' || version
        from generate_series(1, 2) version;
      insert into broadcasts(org_id, environment_id, name, sender, template_id, template_version, status, scheduled_at, next_dispatch_at)
        values (org, env, 'Pinned old template', 'sender@upgrade.example.com', template, 1, 'scheduled', now() + interval '1 day', now() + interval '1 day')
        returning id into other;
      insert into broadcast_recipients(org_id, environment_id, broadcast_id, contact_id) values (org, env, other, contact);
      foreach state in array array['scheduled', 'delivered', 'failed', 'canceled'] loop
        done := state <> 'scheduled';
        insert into messages(id, org_id, environment_id, domain_id, request, mime_key, envelope_from, status, scheduled_at, delivery_started_at, delivery_finished_at)
          values (gen_random_uuid(), org, env, domain, jsonb_build_object('subject', 'Preserve ' || state, 'from', 'sender@upgrade.example.com', 'to', jsonb_build_array('reader@example.net')),
            'legacy/' || gen_random_uuid(), 'sender@upgrade.example.com', state, '2030-01-01T00:00:00Z',
            case when done then timestamptz '2025-01-01' end, case when done then timestamptz '2025-01-01' end)
          returning id into other;
        insert into message_recipients(org_id, environment_id, message_id, address, kind, status)
          values (org, env, other, 'reader@example.net', 'to', case when done then state else 'queued' end);
        insert into idempotency(org_id, environment_id, operation, key, body_hash, response, expires_at)
          values (org, env, 'email.send', state, 'original-request-hash', jsonb_build_object('id', other), '2030-01-02T00:00:00Z');
        if state = 'delivered' then
          insert into delivery_events(org_id, environment_id, message_id, source, source_id, type, recipient, data)
            values (org, env, other, 'postal', other::text, 'delivered', 'reader@example.net', '{"code":"250"}');
        end if;
      end loop;
      insert into workflow_runs(org_id, environment_id, workflow_id, transaction_id, parent_transaction_id, payload, status, attempts)
        select org, env, 'preserved', 'run-' || status, 'parent', jsonb_build_object('content', marker), status, 2
        from unnest(array['accepted', 'failed', 'canceled']) status;
      insert into event_outbox(org_id, environment_id, type, data)
        values (org, env, 'email.delivered', '{"metadata_only":true}') returning id into event;
      insert into webhook_endpoints(org_id, environment_id, name, url, secret_cipher)
        values (org, env, 'Preserved webhook', 'https://example.invalid/hooks', 'legacy-secret-cipher') returning id into other;
      insert into webhook_deliveries(org_id, environment_id, endpoint_id, event_id, payload, attempts, next_attempt_at)
        values (org, env, other, event, '{"metadata_only":true}', 2, '2030-01-01T00:00:00Z');
    end loop;
  end loop;
end $$;

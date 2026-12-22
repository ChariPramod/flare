create function world(number int) returns uuid language sql immutable as
    $$ select ('00000000-0000-4000-8000-' || lpad(number::text, 12, '0'))::uuid $$;

do $$ declare owned text; tenant record; begin
    select e.org_id, e.id into tenant from environments e where e.name = 'Development';
    for owned in select c.table_name from information_schema.columns c join information_schema.tables t
        on t.table_name = c.table_name and t.table_schema = c.table_schema and t.table_type = 'BASE TABLE'
        where c.table_schema = 'public' and c.column_name = 'environment_id'
    loop
        execute format('alter table %I alter org_id set default %L, alter environment_id set default %L', owned, tenant.org_id, tenant.id);
    end loop;
    execute format('alter table suppressions alter org_id set default %L', tenant.org_id);
    alter table event_outbox alter actor set default 'test';
end $$;

insert into api_keys(id, name, token_hash, prefix, permission, domain_id, created_by)
    select world(1), 'Billing service', 'hash-1', 'fl_one', 'sending_access', d.id, u.id from domains d, users u;
insert into contacts(id, email, first_name, properties) values
    (world(2), 'ada@example.net', 'Ada', '{"plan": "Pro"}'), (world(3), 'ben@example.net', 'Ben', '{}');
insert into contact_lists(id, name) values (world(4), 'Newsletter');
insert into contact_list_members(list_id, contact_id) values (world(4), world(2));
insert into audience_segments(id, name, definition) values
    (world(5), 'Pro plan', '{"mode": "all", "rules": [{"field": "email", "op": "contains", "value": "ada"}]}'),
    (world(6), 'Ben only', '{"mode": "all", "rules": [{"field": "email", "op": "contains", "value": "ben"}]}');
insert into audience_topics(id, name, default_opt_in) values
    (world(7), 'Product news', true), (world(8), 'Offers', false);
insert into images(id, name, token, object_key, content_type, size, width, height)
    values (world(9), 'logo.png', repeat('t', 43), 'k', 'image/png', 1, 1, 1);
insert into email_templates(id, name, identifier, current_version) values (world(10), 'Welcome', 'welcome', 1);
insert into template_versions(template_id, version, subject, html)
    values (world(10), 1, 'Hello', '<img src="https://cdn.example.com/i/' || repeat('t', 43) || '">');
insert into broadcasts(id, name, sender, template_id, template_version, list_id, topic_id, status)
    values (world(11), 'Spring news', 'Acme <hello@example.com>', world(10), 1, world(4), world(7), 'sent');
insert into broadcasts(id, name, sender, template_id, template_version, segment_id, follow_up_of, follow_up_when)
    values (world(12), 'Spring reminder', 'hello@example.com', world(10), 1, world(5), world(11), 'not_opened');
insert into broadcast_recipients(broadcast_id, contact_id) values (world(11), world(2));
insert into automations(id, identifier, name, definition, graph, enabled) values (world(13), 'welcome-series', 'Welcome series',
    '{"steps": []}', jsonb_build_object('steps', jsonb_build_array(
        jsonb_build_object('key', 'mail', 'type', 'send_email', 'config',
            jsonb_build_object('template', jsonb_build_object('id', 'welcome'), 'topic_id', world(7))),
        jsonb_build_object('key', 'join', 'type', 'add_to_segment', 'config', jsonb_build_object('segment_id', world(4))))), true);
insert into automation_events(id, contact_id, name, external_id) values
    (world(14), world(2), 'signed_up', 'e1'), (world(15), world(2), 'signed_up', 'e2');
insert into automation_runs(id, automation_id, contact_id, event_id, definition, revision, status) values
    (world(16), world(13), world(2), world(14), '{}', 1, 'completed'), (world(17), world(13), world(2), world(15), '{}', 1, 'failed');

insert into request_logs(id, key_id, method, path, status, latency_ms) values
    (world(20), world(1), 'POST', '/emails', 200, 12), (world(21), world(1), 'GET', '/emails/nothing', 404, 2);
insert into messages(id, domain_id, request, envelope_from, status, last_event, subject, submitting_key_id, template_id, request_id)
    select world(22), id, '{}', 'hello@example.com', 'delivered', 'opened', 'Your receipt', world(1), world(10), world(20)::text from domains;
insert into messages(id, domain_id, request, envelope_from, status, subject, broadcast_id, contact_id)
    select world(23), id, '{}', 'hello@example.com', 'failed', 'Spring news', world(11), world(2) from domains;
insert into messages(id, domain_id, request, envelope_from, status, subject, automation_run_id, contact_id)
    select world(24), id, '{}', 'support@example.com', 'sent', 'Welcome aboard', world(16), world(2) from domains;
insert into message_recipients(message_id, address, kind) values
    (world(22), 'ada@example.net', 'to'), (world(22), 'ben@example.net', 'cc'), (world(22), 'eve@example.net', 'cc'),
    (world(23), 'ada@example.net', 'to'), (world(24), 'ada@example.net', 'to');
insert into suppressions(id, address, reason) values (world(25), 'ada@example.net', 'manual');

insert into webhook_endpoints(id, name, url, secret_cipher, domain_ids)
    select world(30), 'Orders', 'https://hooks.example.com', 'x', array[id] from domains;
insert into event_outbox(id, type, data)
    select world(100 + n), 'email.opened', jsonb_build_object('email_id', world(22)) from generate_series(1, 7) n;
insert into event_outbox(id, type, data) values (world(31), 'email.received', jsonb_build_object('email_id', world(35)));
insert into webhook_deliveries(id, endpoint_id, event_id, payload, status, created_at)
    select world(200 + n), world(30), world(100 + n), '{}', case when n = 1 then 'failed' else 'delivered' end, now() + make_interval(secs => n)
    from generate_series(1, 7) n;
insert into webhook_deliveries(id, endpoint_id, event_id, payload, status) values (world(32), world(30), world(31), '{}', 'delivered');
insert into request_logs(id, key_id, method, path, status, latency_ms, response_body) values
    (world(33), world(1), 'POST', '/webhooks/' || world(30) || '/test', 500, 9, '{}'),
    (world(34), world(1), 'POST', '/v1/broadcasts', 201, 9, jsonb_build_object('id', world(11)));
insert into request_logs(id, actor_id, method, path, status, latency_ms) select world(29), id, 'PATCH', '/templates/welcome', 200, 9 from users;

insert into inbound_messages(id, domain_id, postal_id, content_hash, mail_from, rcpt_to, raw_key, size, status, subject, sender_address)
    select world(35), id, 'p1', 'h', 'ada@example.net', 'support+42@example.com', 'k', 10, 'parsed', 'A question', 'Ada@example.net' from domains;
insert into inboxes(id, domain_id, email_address, name) select world(36), id, 'support@example.com', 'Support' from domains;
insert into inbox_threads(id, inbox_id, subject, subject_key, folder, last_activity_at)
    values (world(37), world(36), 'A question', 'a question', 'inbox', now());
insert into inbox_emails(inbox_id, id, thread_id, direction, sender, participants, has_attachment, read, received_at, search) values
    (world(36), world(35), world(37), 'inbound', 'ada@example.net', array['ada@example.net', 'support@example.com'], false, false, now(), ''),
    (world(36), world(24), world(37), 'outbound', 'support@example.com', array['ada@example.net'], false, true, now(), '');
insert into inbound_routes(id, domain_id, recipient, webhook_id) select world(38), id, 'support@example.com', world(30) from domains;
insert into inbound_routes(id, domain_id, recipient, inbox_id) select world(39), id, 'sup*@example.com', world(36) from domains;
insert into forwarding_rules(id, domain_id, recipient, sender, destinations)
    select world(40), id, 'sup_ort@example.com', 'hello@example.com', '[]' from domains;
insert into dmarc_reports(id, domain_id, reporter, report_id, policy, begins_at, ends_at)
    select world(41), id, 'mail.example.org', 'r1', 'none', now(), now() from domains;

insert into layouts(id, identifier, name) values (world(50), 'main', 'Main layout');
insert into layout_versions(layout_id, version, html) values (world(50), 1, '<img src="/i/' || repeat('t', 43) || '">');
update layouts set current_version = 1;
insert into integrations(id, identifier, provider, channel, name, credential_cipher, active) values
    (world(51), 'sms-main', 'twilio', 'sms', 'Text messages', 'x', true), (world(52), 'push-main', 'fcm', 'push', 'Push', 'x', true);
insert into workflows(id, identifier, definition, source_definition) values (world(53), 'order-shipped',
    '{"name": "Order shipped", "steps": [{"stepId": "mail", "type": "email"}, {"stepId": "text", "type": "sms"}]}',
    jsonb_build_object('name', 'Order shipped', 'steps', jsonb_build_array(
        jsonb_build_object('stepId', 'mail', 'type', 'email', 'controlValues', jsonb_build_object('layoutIdentifier', 'main', 'templateId', world(10))),
        jsonb_build_object('stepId', 'text', 'type', 'sms'))));
insert into translations(workflow_identifier, locale) values ('order-shipped', 'fr_FR');
insert into subscribers(id, subscriber_id, profile) values (world(54), 'user-1', '{"firstName": "Ada", "email": "Ada@example.net"}');
insert into topics(id, key, name) values (world(55), 'orders', 'Orders');
insert into topic_subscriptions(topic_id, subscriber_id) values (world(55), 'user-1');
insert into workflow_runs(id, workflow_id, transaction_id, parent_transaction_id, payload, definition)
    select world(run), 'order-shipped', transaction, transaction, '{}', '{"workflowId": "order-shipped", "name": "Order shipped",
        "steps": [{"stepId": "text", "name": "Text", "type": "sms", "controlValues": {}}]}'
    from (values (56, 't1'), (57, 't2')) as made(run, transaction);
update workflow_runs set topics = '{orders}' where id = world(56);
insert into workflow_executions(id, run_id, workflow_id, subscriber_id, status) values
    (world(58), world(56), 'order-shipped', 'user-1', 'completed'), (world(59), world(57), 'order-shipped', 'user-1', 'failed');
insert into messages(id, domain_id, request, envelope_from, status, subject)
    select world(60), id, '{}', 'hello@example.com', 'sent', 'Shipped' from domains;
insert into message_recipients(message_id, address, kind) values (world(60), 'ada@example.net', 'to');
insert into workflow_execution_steps(execution_id, step_id, ordinal, type, status, message_id)
    values (world(58), 'mail', 0, 'email', 'completed', world(60));
insert into workflow_execution_steps(execution_id, step_id, ordinal, type, status, integration_id)
    values (world(59), 'text', 1, 'sms', 'failed', world(51));

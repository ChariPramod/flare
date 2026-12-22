UPDATE messages SET delivery_finished_at = coalesce(delivery_finished_at,updated_at), last_event = 'canceled'
  WHERE status = 'canceled' AND (delivery_finished_at IS NULL OR last_event IS DISTINCT FROM 'canceled');

WITH seen AS (
  SELECT r.org_id, r.environment_id, r.message_id, r.address,
    min(e.created_at) FILTER (WHERE e.type = 'sent') AS sent,
    min(e.created_at) FILTER (WHERE e.type = 'delivered') AS delivered,
    min(e.created_at) FILTER (WHERE e.type = 'bounced') AS bounced,
    min(e.created_at) FILTER (WHERE e.type = 'complained') AS complained,
    min(e.created_at) FILTER (WHERE e.type = 'opened') AS opened,
    min(e.created_at) FILTER (WHERE e.type = 'clicked') AS clicked,
    count(*) FILTER (WHERE e.type = 'opened') AS opens,
    count(*) FILTER (WHERE e.type = 'clicked') AS clicks
  FROM delivery_events e
  JOIN message_recipients r ON r.org_id = e.org_id AND r.environment_id = e.environment_id AND r.message_id = e.message_id
    AND (e.recipient IS NULL OR lower(e.recipient) = r.address)
  WHERE e.created_at > now() - interval '90 days' AND e.type IN ('sent','delivered','bounced','complained','opened','clicked')
    AND num_nonnulls(r.sent_at,r.delivered_at,r.bounced_at,r.complained_at,r.opened_at,r.clicked_at) = 0
  GROUP BY 1,2,3,4
)
UPDATE message_recipients r SET
  sent_at = least(s.sent,s.delivered,s.bounced,s.complained,s.opened,s.clicked),
  delivered_at = s.delivered, bounced_at = s.bounced, complained_at = s.complained,
  opened_at = s.opened, clicked_at = s.clicked, open_count = s.opens, click_count = s.clicks
FROM seen s
WHERE r.org_id = s.org_id AND r.environment_id = s.environment_id AND r.message_id = s.message_id AND r.address = s.address;

UPDATE message_recipients r SET sent_at = m.delivery_finished_at
FROM messages m
WHERE r.org_id = m.org_id AND r.environment_id = m.environment_id AND r.message_id = m.id
  AND r.sent_at IS NULL AND r.status = 'sent' AND m.delivery_finished_at > now() - interval '90 days';

WITH seen AS (
  SELECT org_id, environment_id, message_id, min(sent_at) AS sent, bool_or(opened_at IS NOT NULL) AS opened, bool_or(clicked_at IS NOT NULL) AS clicked
  FROM message_recipients WHERE sent_at IS NOT NULL GROUP BY 1,2,3
)
UPDATE messages m SET sent_at = s.sent,
  last_event = CASE WHEN m.status NOT IN ('sent','delivered') THEN m.status WHEN s.clicked THEN 'clicked' WHEN s.opened THEN 'opened' ELSE m.status END
FROM seen s
WHERE m.org_id = s.org_id AND m.environment_id = s.environment_id AND m.id = s.message_id AND m.sent_at IS NULL;

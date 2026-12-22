INSERT INTO contact_events(org_id,environment_id,contact_id,type,subject_id,created_at)
  SELECT m.org_id,m.environment_id,m.contact_id,'segment_added',m.list_id,m.created_at FROM contact_list_members m
  WHERE NOT EXISTS (SELECT 1 FROM contact_events e WHERE e.org_id = m.org_id AND e.environment_id = m.environment_id
    AND e.contact_id = m.contact_id AND e.subject_id = m.list_id);
INSERT INTO contact_events(org_id,environment_id,contact_id,type,created_at)
  SELECT c.org_id,c.environment_id,c.id,'unsubscribed',c.unsubscribed_at FROM contacts c
  WHERE c.unsubscribed AND c.unsubscribed_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM contact_events e WHERE e.org_id = c.org_id AND e.environment_id = c.environment_id
      AND e.contact_id = c.id AND e.type = 'unsubscribed');

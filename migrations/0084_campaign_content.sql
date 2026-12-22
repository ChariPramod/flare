GRANT DELETE ON template_versions TO flare_tenant;
CREATE POLICY only_campaign_content ON template_versions AS RESTRICTIVE FOR DELETE TO flare_tenant
  USING (EXISTS (SELECT 1 FROM email_templates t WHERE t.id = template_id AND t.identifier ~ '^campaign-[0-9a-f-]{36}$'));

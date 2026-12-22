'use client';
import { Pencil } from 'lucide-react';
import { date } from '../../lib/api';
import { Button } from '../ds/button';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { TextLink } from '../ds/text-link';
import { amount, ruleText, type Rule } from './alerts';
import styles from './rule-dialog.module.css';
import { RuleTest } from './rule-test';

export function RuleDrawer({
  rule,
  open,
  onEdit,
  onClose,
}: {
  rule?: Rule;
  open: boolean;
  onEdit?: (rule: Rule) => void;
  onClose: () => void;
}) {
  return (
    <Drawer open={open && Boolean(rule)} onOpenChange={(next) => !next && onClose()}>
      <DrawerContent>
        {rule && (
          <>
            <DrawerHeader title={rule.name} description={`Alerts when ${ruleText(rule)}.`} />
            <DrawerBody>
              <div className={styles.form}>
                <RuleTest path={`platform/alerts/rules/${rule.id}/test`} body="{}" />
                <KeyValueList>
                  <KeyValue label="Last value">
                    {rule.last_value === null
                      ? rule.evaluated_at
                        ? 'Not enough email'
                        : 'Not checked yet'
                      : amount(rule.last_value, rule.unit)}
                  </KeyValue>
                  {rule.evaluated_at && (
                    <KeyValue label="Last check">{date(rule.evaluated_at)}</KeyValue>
                  )}
                  <KeyValue label="Emails">{rule.emails.join(', ') || 'Nobody'}</KeyValue>
                  <KeyValue label="Past alerts">
                    <TextLink href={`/alerts?history=${rule.id}#history`}>
                      See when it alerted
                    </TextLink>
                  </KeyValue>
                </KeyValueList>
              </div>
            </DrawerBody>
            {onEdit && (
              <DrawerFooter>
                <Button leading={<Pencil size={16} />} onClick={() => onEdit(rule)}>
                  Edit rule
                </Button>
              </DrawerFooter>
            )}
          </>
        )}
      </DrawerContent>
    </Drawer>
  );
}

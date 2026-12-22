'use client';
import { FlaskConical, Trash2 } from 'lucide-react';
import { date } from '../lib/api';
import { hrefOf } from '../lib/connections';
import { recipientText, targetText, type ReceivingRule } from '../lib/receiving';
import { ApiRequestButton } from './api-request';
import { StatusPill } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DrawerBody, DrawerFooter, DrawerHeader } from './ds/drawer';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { SkeletonSwap, SkeletonText } from './ds/skeleton';
import { TextLink } from './ds/text-link';
import { useRules, useWebhooks } from './receiving-rule-data';
import { ProblemBanner } from './sending-parts';
import styles from './sending.module.css';

function GoesTo({ rule }: { rule: ReceivingRule }) {
  const webhooks = useWebhooks().data?.data;
  if (rule.webhook_id)
    return (
      <TextLink href={hrefOf('webhook', { id: rule.webhook_id })}>
        {targetText(rule, webhooks)}
      </TextLink>
    );
  if (rule.inbox_id)
    return <TextLink href={hrefOf('inbox', { id: rule.inbox_id })}>A team inbox</TextLink>;
  return targetText(rule);
}

const nextStep = (rule: ReceivingRule) =>
  rule.webhook_id
    ? 'The webhook gets an email.received event for each message.'
    : rule.inbox_id
      ? 'The message becomes a conversation that your team can answer.'
      : 'Flare sends a copy on. Automatic replies are left out, so two mailboxes never answer each other forever.';

export function RuleFace({
  id,
  writable,
  onTest,
  onDelete,
}: {
  id: string;
  writable: boolean;
  onTest: (rule: ReceivingRule) => void;
  onDelete: (rule: ReceivingRule) => void;
}) {
  const query = useRules();
  const rule = query.data?.data.find((row) => row.id === id);
  return (
    <>
      <DrawerHeader
        title={rule ? recipientText(rule) : 'Forwarding rule'}
        description="What happens to mail for this address, after it arrives here."
      />
      <DrawerBody>
        <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={6} />}>
          {rule ? (
            <div className={styles.fields}>
              <KeyValueList>
                <KeyValue label="State">
                  <StatusPill tone={rule.enabled ? 'sage' : 'neutral'}>
                    {rule.enabled ? 'Enabled' : 'Disabled'}
                  </StatusPill>
                </KeyValue>
                <KeyValue label="Goes to">
                  <GoesTo rule={rule} />
                </KeyValue>
                {rule.forward && <KeyValue label="Forwarded as">{rule.forward.from}</KeyValue>}
                <KeyValue label="Created">{date(rule.created_at)}</KeyValue>
                <KeyValue label="Mail for it">
                  <TextLink
                    href={hrefOf('inbound', { filter: { q: rule.recipient.replace('*@', '@') } })}
                  >
                    Received email
                  </TextLink>
                </KeyValue>
                <KeyValue label="Rule ID" mono copy={rule.id}>
                  {rule.id}
                </KeyValue>
              </KeyValueList>
              <section className={styles.story}>
                <h3>What it does</h3>
                <p>{nextStep(rule)}</p>
              </section>
              <span>
                <ApiRequestButton
                  label="Make this rule with the API"
                  title="Make this rule with the API"
                  call={{
                    method: 'POST',
                    path: '/emails/receiving/rules',
                    body: {
                      recipient: rule.recipient,
                      ...(rule.forward && { forward: rule.forward }),
                      ...(rule.webhook_id && { webhook_id: rule.webhook_id }),
                      ...(rule.inbox_id && { inbox_id: rule.inbox_id }),
                    },
                  }}
                />
              </span>
            </div>
          ) : query.error ? (
            <ProblemBanner title="The rule could not be read" error={query.error} />
          ) : (
            <Banner tone="amber" title="This rule is gone">
              Someone deleted it, or it belongs to another environment.
            </Banner>
          )}
        </SkeletonSwap>
      </DrawerBody>
      {rule && writable && (
        <DrawerFooter>
          <Button
            variant="outline"
            leading={<Trash2 size={16} aria-hidden="true" />}
            onClick={() => onDelete(rule)}
          >
            Delete
          </Button>
          <Button
            variant="primary"
            leading={<FlaskConical size={16} aria-hidden="true" />}
            onClick={() => onTest(rule)}
          >
            Test rule
          </Button>
        </DrawerFooter>
      )}
    </>
  );
}

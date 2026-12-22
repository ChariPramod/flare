'use client';

import { FlaskConical, Pencil, Power } from 'lucide-react';
import { useState } from 'react';
import { api, type WorkflowRow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { StatusPill } from '../ds/badge';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { ConfirmDialog } from '../ds/dialog';
import { DrawerBody, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { TextLink } from '../ds/text-link';
import { toast } from '../ds/toast';
import { isEmptyLogic, readRules, rulesText } from '../workflows/condition';
import { kindName } from '../workflows/steps';
import { IntegrationRuns } from './integration-runs';
import { dependents, inOrder, lastResult, withoutIt } from './integration-use';
import styles from './integrations.module.css';
import { canLead, type Integration } from './providers';
import { canTest } from './trial';

export type Task = 'connect' | 'change' | 'credentials' | 'test' | 'remove';

export const conditionText = ({ conditions }: Integration) => {
  if (isEmptyLogic(conditions)) return undefined;
  const rules = readRules(conditions);
  return rules ? `Only if ${rulesText(rules)}` : 'Has a custom condition';
};

export function IntegrationPanel({
  row,
  rows,
  workflows,
  provider,
  writable,
  ask,
  reload,
}: {
  row: Integration;
  rows: Integration[];
  workflows: WorkflowRow[];
  provider: string;
  writable: boolean;
  ask: (task: Task, row: Integration) => void;
  reload: () => Promise<unknown>;
}) {
  const [asking, setAsking] = useState(false);
  const kind = kindName(row.channel);
  const order = inOrder(row.channel, rows);
  const used = dependents(row.channel, workflows);
  const effect = withoutIt(row, rows, used);
  const save = async (active: boolean) => {
    await api(`platform/integrations/${row.id}`, 'PATCH', { active });
    await reload();
    toast.success(`${row.name} is switched ${active ? 'on' : 'off'}`);
  };
  return (
    <>
      <DrawerHeader title={row.name} description={`${kind} through ${provider}`} />
      <DrawerBody>
        <div className={styles.panel}>
          {!row.credentials && (
            <Banner tone="amber" title="Flare can’t read its credentials">
              Remove it and connect it again.
            </Banner>
          )}
          <KeyValueList>
            <KeyValue label="Status">
              <StatusPill tone={row.active ? 'sage' : 'neutral'}>
                {row.active ? 'Active' : 'Inactive'}
              </StatusPill>
            </KeyValue>
            <KeyValue label="Identifier" mono copy={row.identifier}>
              {row.identifier}
            </KeyValue>
            {conditionText(row) && <KeyValue label="Condition">{conditionText(row)}</KeyValue>}
            {row.last_used_at !== undefined && (
              <KeyValue label="Workflow messages">
                {row.failed_30d ? (
                  <TextLink
                    href={hrefOf('workflow-run', {
                      filter: { view: 'people', integration: row.identifier, status: 'failed' },
                    })}
                  >
                    {lastResult(row)}
                  </TextLink>
                ) : (
                  lastResult(row)
                )}
              </KeyValue>
            )}
          </KeyValueList>
          {row.channel !== 'in_app' && (
            <section className={styles.part}>
              <h3>Which one Flare takes</h3>
              {order.length ? (
                <ol className={styles.order}>
                  {order.map((item) => (
                    <li key={item.id} aria-current={item.id === row.id || undefined}>
                      <span className={styles.rowWords}>
                        {item.id === row.id ? (
                          <strong>{item.name}</strong>
                        ) : (
                          <TextLink variant="quiet" href={hrefOf('integration', { id: item.id })}>
                            {item.name}
                          </TextLink>
                        )}
                        {conditionText(item) && <small>{conditionText(item)}</small>}
                      </span>
                      <span className={styles.text}>
                        {item.is_primary && canLead(item.channel)
                          ? 'Primary'
                          : `Order ${item.priority}`}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className={styles.text}>No {kind} provider is active.</p>
              )}
              <p className={styles.text}>
                For each message Flare takes the first one whose condition is true. If that provider
                refuses the message, the step fails. It does not go to the next one.
              </p>
            </section>
          )}
          <section className={styles.part}>
            <h3>Workflows that need it</h3>
            {used.length > 0 && (
              <ul className={styles.rows}>
                {used.map(({ id, name }) => (
                  <li key={id}>
                    <TextLink variant="quiet" href={hrefOf('workflow', { id })}>
                      {name}
                    </TextLink>
                  </li>
                ))}
              </ul>
            )}
            <p className={styles.text}>
              {used.length > 0 && row.active && 'Without it: '}
              {effect.text}
              {row.channel === 'email' && ' Email steps with a sender of their own do not need it.'}
            </p>
          </section>
          <section className={styles.part}>
            <h3>What it sent last</h3>
            <IntegrationRuns row={row} />
          </section>
        </div>
      </DrawerBody>
      {writable && (
        <DrawerFooter>
          <Button
            variant="ghost"
            leading={<Power size={16} aria-hidden="true" />}
            onClick={() => (row.active ? setAsking(true) : void save(true))}
          >
            {row.active ? 'Switch off' : 'Switch on'}
          </Button>
          <Button
            variant="outline"
            leading={<Pencil size={16} aria-hidden="true" />}
            onClick={() => ask('change', row)}
          >
            Change
          </Button>
          {canTest(row.channel) && (
            <Button
              variant="primary"
              leading={<FlaskConical size={16} aria-hidden="true" />}
              onClick={() => ask('test', row)}
            >
              Send a test
            </Button>
          )}
        </DrawerFooter>
      )}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<Power size={18} aria-hidden="true" />}
        title={`Switch ${row.name} off?`}
        description={`${effect.text} You can switch it on again at any time.`}
        confirmLabel="Switch it off"
        onConfirm={() => save(false)}
      />
    </>
  );
}

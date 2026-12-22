'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Layers } from 'lucide-react';
import { useState } from 'react';
import { api, type WorkflowRow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { nameList } from '../content-names';
import styles from '../content-pages.module.css';
import { StatusPill } from '../ds/badge';
import { Button } from '../ds/button';
import { ConfirmDialog } from '../ds/dialog';
import { SectionCard } from '../ds/page-layout';
import { TextLink } from '../ds/text-link';
import { toast } from '../ds/toast';
import { onVersion, type LayoutUse } from './layout-model';

async function move(layout: string, version: number, workflow: string) {
  const path = `workflows/${encodeURIComponent(workflow)}`;
  const row = await api<WorkflowRow>(path);
  await api(path, 'PUT', onVersion(row.source_definition ?? row.definition, layout, version));
}

export function LayoutUses({
  id,
  current,
  unsaved,
  users,
  state,
  editable,
}: {
  id: string;
  current: number;
  unsaved: boolean;
  users: LayoutUse[];
  state: 'ready' | 'waiting' | 'failed';
  editable: boolean;
}) {
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const behind = users.filter(({ version }) => version !== current);
  const names = nameList([...new Set(behind.map(({ name }) => name))], 5);
  const those = behind.length === 1 ? 'workflow' : 'workflows';
  const moveAll = async () => {
    const moved: string[] = [];
    try {
      for (const workflow of new Set(behind.map((row) => row.id))) {
        await move(id, current, workflow);
        moved.push(workflow);
      }
    } finally {
      await client.invalidateQueries({ queryKey: ['api'] });
    }
    toast.success(
      `${nameList(behind.map(({ name }) => name))} now ${moved.length === 1 ? 'uses' : 'use'} version ${current}`,
    );
  };
  return (
    <SectionCard
      title="Used by"
      data-tour="layouts-used"
      description={
        unsaved && users.length > 0
          ? `Saving makes version ${current + 1}. Nothing changes for these until you move them to it.`
          : undefined
      }
      note={behind.length > 0 && 'A workflow keeps the version it was saved with.'}
    >
      {users.length ? (
        <div className={styles.stack}>
          <ul className={styles.users}>
            {users.map((row) => (
              <li key={`${row.id}:${row.version}`}>
                <span className={styles.user}>
                  <TextLink href={hrefOf('workflow', { id: row.id })} variant="inherit">
                    {row.name}
                  </TextLink>
                  <span className={styles.note}>
                    {row.version === current
                      ? 'Uses the latest version'
                      : `Still uses version ${row.version}`}
                  </span>
                </span>
                <StatusPill tone={row.status === 'active' ? 'sage' : 'neutral'}>
                  {row.status === 'active' ? 'Active' : 'Off'}
                </StatusPill>
              </li>
            ))}
          </ul>
          {editable && behind.length > 0 && (
            <div>
              <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
                {`Move ${behind.length === 1 ? 'it' : `all ${behind.length}`} to version ${current}`}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <p className={styles.note}>
          {state === 'failed'
            ? 'Flare could not check which workflows use it.'
            : state === 'waiting'
              ? 'Checking…'
              : 'No workflow uses this layout. Pick it in the email step of a workflow.'}
        </p>
      )}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<Layers size={18} aria-hidden="true" />}
        confirmVariant="primary"
        title={`Move ${behind.length} ${those} to version ${current}?`}
        description={`This changes and saves ${names}. Their next emails have the frame of version ${current}. Emails already sent stay as they are.`}
        confirmLabel={`Use version ${current}`}
        onConfirm={moveAll}
      />
    </SectionCard>
  );
}

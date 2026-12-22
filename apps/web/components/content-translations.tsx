'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useApi, type WorkflowRow } from '../lib/api';
import { hrefOf } from '../lib/connections';
import styles from './content-translations.module.css';
import { useDrafts } from './drafts';
import { Select, SelectItem } from './ds/select';
import { Overview } from './translations/overview';
import type { Rights } from './translations/types';
import { WorkflowWords } from './translations/workflow-words';

export function TranslationsPage(rights: Rights) {
  const params = useSearchParams();
  const router = useRouter();
  const { confirmNavigation } = useDrafts();
  const workflows = useApi<{ data: WorkflowRow[] }>('workflows?limit=100');
  const workflow = params.get('workflow') ?? '';
  const list = workflows.data?.data ?? [];
  const known = list.some(({ identifier }) => identifier === workflow);
  const choose = (next: string) => {
    if (next !== workflow && confirmNavigation())
      router.push(hrefOf('translation', { filter: { workflow: next } }));
  };
  const picker = list.length > 0 && (
    <Select
      aria-label="Translation workflow"
      placeholder="Choose a workflow"
      className={styles.workflow}
      value={workflow}
      onValueChange={choose}
    >
      {workflow && !known && <SelectItem value={workflow}>{workflow}</SelectItem>}
      {list.map((item) => (
        <SelectItem key={item.identifier} value={item.identifier}>
          {item.definition.name}
        </SelectItem>
      ))}
    </Select>
  );
  return workflow ? (
    <WorkflowWords key={workflow} workflow={workflow} picker={picker} {...rights} />
  ) : (
    <Overview picker={picker} none={workflows.data?.data.length === 0} {...rights} />
  );
}

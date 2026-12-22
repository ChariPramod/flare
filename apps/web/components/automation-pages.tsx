'use client';

import { useRouter } from 'next/navigation';
import { AutomationEditor } from './automations/automation-editor';
import { AutomationList } from './automations/automation-list';
import { AutomationRunPage } from './automations/automation-run';

export function AutomationsPage({
  id,
  editable,
  writable,
}: {
  id?: string;
  editable: boolean;
  writable: boolean;
}) {
  const router = useRouter();
  if (!id) return <AutomationList editable={editable} writable={writable} />;
  if (id.startsWith('runs/')) {
    const run = id.slice(5);
    return (
      <AutomationRunPage
        key={run}
        id={run}
        writable={writable}
        onOpen={(next) => router.push(`/automations/runs/${next}`)}
      />
    );
  }
  return <AutomationEditor key={id} id={id} editable={editable} writable={writable} />;
}

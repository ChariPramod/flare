import { useState } from 'react';
import { api, type Session } from '../../lib/api';
import { useDrafts } from '../drafts';

export function useSwitchEnvironment({ principal }: Session) {
  const drafts = useDrafts();
  const [switching, setSwitching] = useState<string>();
  const [problem, setProblem] = useState<unknown>();
  const open = async (environmentId: string, href: string) => {
    if (switching || !drafts.confirmClearAll()) return;
    setSwitching(environmentId);
    setProblem(undefined);
    try {
      await api('session/switch', 'POST', { orgId: principal.orgId, environmentId });
      drafts.clearAll();
      location.assign(href);
    } catch (error) {
      setProblem(error);
      setSwitching(undefined);
    }
  };
  return { open, switching, problem };
}

'use client';

import { useEffect, useState } from 'react';
import type { Session } from '../../lib/api';
import type { ContactSummary, HomeDomain } from '../../lib/campaign-home';
import { useQuiet, useTestInbox, type ApiKey } from './sections/data';
import { savedSetupReply, saveSetupReply, setupKey, setupOf, type Setup } from './setup';

export function useSetup(
  session: Session,
  writable: boolean,
): { setup: Setup | null; dismissed: boolean; dismiss: () => void } {
  const key = setupKey(session.user.id, session.principal.environmentId);
  const [reply, setReply] = useState(() => ({ key, value: savedSetupReply(key) }));
  if (reply.key !== key) setReply({ key, value: savedSetupReply(key) });
  const open = writable && reply.value !== 'finished';
  const keys = useQuiet<ApiKey[]>(open ? 'api-keys' : undefined).data;
  const inbox = useTestInbox().data;
  const captured = inbox?.data.length;
  const sent = useQuiet<unknown[]>(open && captured === 0 ? 'emails' : undefined).data?.length;
  const contacts = useQuiet<ContactSummary>(open ? 'contacts/summary' : undefined).data;
  const domains = useQuiet<HomeDomain[]>(open ? 'domains' : undefined).data;
  const testEmails = captured || sent;
  const ready =
    open && keys && contacts && domains && testEmails !== undefined
      ? { keys: keys.length, testEmails, contacts: contacts.total, domains }
      : undefined;
  const setup = ready ? setupOf(ready) : null;
  const finished = ready !== undefined && setup === null;
  useEffect(() => {
    if (finished) saveSetupReply(key, 'finished');
  }, [finished, key]);
  return {
    setup,
    dismissed: setup !== null && reply.value === setup.next.id,
    dismiss: () => {
      if (!setup) return;
      saveSetupReply(key, setup.next.id);
      setReply({ key, value: setup.next.id });
    },
  };
}

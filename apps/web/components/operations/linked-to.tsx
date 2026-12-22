'use client';
import { useApi } from '../../lib/api';
import {
  splitConnections,
  type ConnectionKind,
  type Connections as Connected,
  type ObjectKind,
} from '../../lib/connections';
import { Connections } from '../connections';

export function LinkedTo({
  kind,
  id,
  skip,
}: {
  kind: ObjectKind;
  id: string;
  skip: ConnectionKind[];
}) {
  const { data } = useApi<Connected>(`connections/${kind}/${encodeURIComponent(id)}`, 30000);
  const shown = data?.data.filter((item) => !skip.includes(item.kind)) ?? [];
  if (!splitConnections(shown).present.length) return null;
  const missing = Object.fromEntries(shown.map((item) => [item.kind, null]));
  return <Connections kind={kind} id={id} skip={skip} missing={missing} />;
}

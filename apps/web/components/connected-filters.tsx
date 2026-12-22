'use client';

import { useApi } from '../lib/api';
import {
  filterKinds,
  kindNames,
  type Connections as Connected,
  type ObjectKind,
} from '../lib/connections';
import { kindIcons } from './connections';
import { AppliedFilter } from './ds/filter-chip';
import { Spinner } from './ds/spinner';

export function ConnectedFilters({
  filter,
  kinds = filterKinds,
  onRemove,
}: {
  filter: Record<string, string>;
  kinds?: Record<string, ObjectKind>;
  onRemove: (key: string) => void;
}) {
  return Object.entries(filter).map(([key, id]) => {
    const kind = kinds[key];
    return kind ? (
      <ConnectedChip key={key} kind={kind} id={id} onRemove={() => onRemove(key)} />
    ) : null;
  });
}

function ConnectedChip({
  kind,
  id,
  onRemove,
}: {
  kind: ObjectKind;
  id: string;
  onRemove: () => void;
}) {
  const query = useApi<Connected>(`connections/${kind}/${encodeURIComponent(id)}`);
  const Icon = kindIcons[kind];
  const name = query.data?.object.name;
  return (
    <AppliedFilter
      name={kindNames[kind][0]}
      icon={<Icon size={14} aria-hidden="true" />}
      operator="is"
      onRemove={onRemove}
    >
      {name ?? (query.isPending ? <Spinner size={12} label="Loading the name" /> : id.slice(0, 8))}
    </AppliedFilter>
  );
}

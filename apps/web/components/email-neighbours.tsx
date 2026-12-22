'use client';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useApi } from '../lib/api';
import { IconButton } from './ds/button';
import { usePageKey } from './ds/page-keys';
import { Tooltip } from './ds/tooltip';
import { emailPlace, readEmailFilter } from './email-filter';
import type { CursorPage } from './sending-list';

type Neighbour = { id: string; subject: string | null };

export function EmailNeighbours({ id }: { id: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const { filter } = readEmailFilter(params);
  const place = emailPlace(params);
  const beside = (side: 'before' | 'after') =>
    `platform/emails?${new URLSearchParams({ limit: '1', [side]: id, ...filter })}`;
  const hrefTo = (page?: CursorPage<Neighbour>) =>
    page?.data[0] && `/emails/${page.data[0].id}${place}`;
  const newer = hrefTo(useApi<CursorPage<Neighbour>>(beside('before'), 15000).data);
  const older = hrefTo(useApi<CursorPage<Neighbour>>(beside('after')).data);
  usePageKey(newer && 'k', () => router.push(newer!));
  usePageKey(older && 'j', () => router.push(older!));
  const steps = [
    { label: 'Newer email', key: 'K', href: newer, Icon: ChevronUp },
    { label: 'Older email', key: 'J', href: older, Icon: ChevronDown },
  ];
  return steps.map(({ label, key, href, Icon }) => (
    <Tooltip key={label} label={label} shortcut={key}>
      <IconButton
        label={label}
        variant="outline"
        shortcut={key}
        disabled={!href}
        onClick={() => href && router.push(href)}
      >
        <Icon size={16} aria-hidden="true" />
      </IconButton>
    </Tooltip>
  ));
}

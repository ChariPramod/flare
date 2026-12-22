'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { CampaignComposer } from './campaign-composer';
import { CampaignDetail } from './campaign-detail';
import { CampaignList } from './campaign-list';
import { savedAddress } from './campaign-model';

export function BroadcastsPage({ id, writable }: { id?: string; writable: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  if (id) return <CampaignDetail key={id} id={id} writable={writable} />;
  if (writable && params.get('create') === '1')
    return (
      <CampaignComposer
        listId={params.get('list_id') ?? ''}
        close={() => router.replace('/broadcasts')}
        complete={(saved, delivery) => router.replace(savedAddress(saved, delivery))}
      />
    );
  return <CampaignList writable={writable} />;
}

'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { connectedFilter } from '../lib/connections';
import { CampaignCompare } from './campaign-compare';
import { CampaignComposer } from './campaign-composer';
import { CampaignDetail } from './campaign-detail';
import { CampaignList } from './campaign-list';
import { savedAddress } from './campaign-model';

const beginnings = ['list_id', 'segment_id', 'topic_id', 'template_id'];

export function BroadcastsPage({ id, writable }: { id?: string; writable: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  if (id) return <CampaignDetail key={id} id={id} writable={writable} />;
  if (writable && params.get('create') === '1')
    return (
      <CampaignComposer
        begin={connectedFilter(params, beginnings)}
        close={() => router.replace('/broadcasts')}
        complete={(saved, delivery) => router.replace(savedAddress(saved, delivery))}
      />
    );
  if (params.has('compare')) return <CampaignCompare />;
  return <CampaignList writable={writable} />;
}

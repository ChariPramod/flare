'use client';
import { useSearchParams } from 'next/navigation';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { ImageLibrary } from './email-builder/image-library';
import { writeAddress } from './sending-list';

export function ImagesPage({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  return (
    <PageBody>
      <PageHeader
        title="Images"
        description="The logos and photos in your emails. Every image has a public address that works in any email app."
      />
      <ImageLibrary
        writable={writable}
        opened={params.get('image') ?? ''}
        onOpen={(image) => writeAddress('', { image }, image ? 'push' : 'replace')}
      />
    </PageBody>
  );
}

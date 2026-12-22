'use client';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { ImageLibrary } from './email-builder/image-library';

export function ImagesPage({ writable }: { writable: boolean }) {
  return (
    <PageBody>
      <PageHeader
        title="Images"
        description="The logos and photos in your emails. Every image has a public address that works in any email app."
      />
      <ImageLibrary writable={writable} />
    </PageBody>
  );
}

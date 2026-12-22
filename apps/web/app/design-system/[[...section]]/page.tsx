import { SectionPage } from '../section-page';

export default async function Page({ params }: { params: Promise<{ section?: string[] }> }) {
  const { section } = await params;
  return <SectionPage id={section?.join('/') ?? 'foundations'} />;
}
